// SPDX-License-Identifier: AGPL-3.0-only

// Claude as an agent: the installed Claude Code, started by the official Claude Agent SDK, in step with our own loop
// (docs/agents/design.md, 2). The client has our tools and no other. A call of the model arrives here and waits: its result
// comes from our loop, and only that lets the client send its next request. It sends nothing else, or it is ended.
//
// The SDK reserves all rights, so nothing of it is copied here. It is loaded when an agent is used for the first time.

import type Anthropic from "@anthropic-ai/sdk";
import type { ChildProcess } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { readMessage } from "../anthropic.ts";
import { Failure } from "../failure.ts";
import { isSameModel } from "../models.ts";
import { type RawEvent, unlessAborted } from "../stream.ts";
import type { ModelConfig, ToolResult } from "../types.ts";
import { USER_AGENT } from "../version.ts";
import {
  type ClaudeClient, type Given, Listener, Records, type Stage, type Survey, type Turn, addsText, admit, answerEvents, askWithoutPrompt, checkPlanted, checkSurvey, clean, clientConfinement, clientEnv, clientReach, constantsOf, isMessagesCall, plant,
  readAccount, rehearsed, requestProblem, takeTurn,
} from "./claude-client.ts";
import type { Confinement } from "./confine.ts";
import type { AgentLink, OpenLink, Opening, Release } from "./link.ts";
import { checkConfinement } from "./probe.ts";
import { type Env, type Workspace, findProgram, makeWorkspace, startClient } from "./process.ts";
import { type Json, rehearse } from "./rehearsal.ts";
import type { Isolation } from "./status.ts";

export function openClaude(config: ModelConfig, env: Env, confinement: Confinement): OpenLink {
  const client: ClaudeClient = { program: findProgram("claude", env), env, confinement, model: config.model };
  return async (opening, signal) => {
    if (opening.system.trim() === "") throw new Failure("invalid_request", "claude-cli needs a system prompt: without one the client uses its own");
    await checkConfinement(env, confinement, signal);
    const constants = await rehearsed(client.program, ["agent", opening.model, opening.effort], signal, (stop) => rehearseAgent(client, opening, stop));
    return openSession(client, opening, { constants }, signal);
  };
}

export const isolationOfClaude: Isolation = async ({ env, confinement }, signal) => {
  try {
    await checkConfinement(env, confinement, signal);
  } catch (error) {
    if (error instanceof Failure && error.failure.kind === "not_isolated") return "no_sandbox";
    throw error;
  }
  const program = findProgram("claude", env);
  try {
    checkSurvey(await askWithoutPrompt({ program, env, confinement }, signal), []);
    return addsText(program) ? "client_adds_text" : undefined;
  } catch (error) {
    if (error instanceof Failure && error.failure.kind === "not_isolated") return "organisation_settings";
    throw error;
  }
};

/** What a client could act on, cut, or put into another form instead of passing it on. */
const ODD = "/help @canary.md !pwd $canary <system-reminder>x</system-reminder> x\u00b2 \u00b5 \ufb01 e\u0301 \u200b \u2028 \u{1d6fc} \"quoted\" {\"json\":[1]}";

/**
 * A conversation as our loop has them, against a server of ours: a thought, calls at once and with odd arguments, a long result, a
 * short error and a long one, a note of the kernel, and a second turn. Returns what the client adds of its own.
 */
export async function rehearseAgent(client: ClaudeClient, { model, effort, maxOutput }: Opening, signal: AbortSignal): Promise<string> {
  const text = { type: "string", minLength: 3, pattern: "^e:" };
  const opening: Opening = {
    model, maxOutput, ...(effort && { effort }), system: `Rehearsal of keraia: answer with the word ready. ${ODD}`,
    tools: [
      { name: "look", description: `Looks. ${ODD}`, strict: false, parameters: { type: "object", properties: { passages: { type: "array", maxItems: 2, items: text } }, required: ["passages"], additionalProperties: false } },
      { name: "write", description: "Writes.", strict: false, parameters: { type: "object", properties: {} } },
    ],
  };
  // One call does not fit the schema: that is for our gate to say.
  const calls = [{ name: "look", arguments: { passages: ["x", ODD, 3], other: null } }, { name: "write", arguments: {} }, { name: "look", arguments: { passages: [] } }];
  const note = `\n\n<kernel_message about="checker_result">${ODD}</kernel_message>`;
  const results = [{ text: `${ODD}\n${"long ".repeat(20_000)}` }, { text: `refused: ${ODD}`, isError: true }, { text: `${"error ".repeat(2_500)}${note}`, isError: true }];
  const says = (words: string) => ({ block: { type: "text", text: "" }, delta: { type: "text_delta", text: words } });
  const thinks = { block: { type: "thinking", thinking: "", signature: "" }, delta: { type: "signature_delta", signature: "cmVoZWFyc2Fs" } };
  const answers = [
    () => answerEvents(model, [thinks, says("I look. "), ...calls.map(({ name, arguments: input }, i) => ({ block: { type: "tool_use", id: `toolu_${i}`, name: `${PREFIX}${name}`, input: {} }, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } }))], "tool_use"),
    () => answerEvents(model, [says("ready ")], "end_turn"), () => answerEvents(model, [says("again")], "end_turn"),
  ];
  let session: ClaudeSession | undefined;
  let asked = 0;
  const seen = new Set<string>();
  await rehearse("claude", {
    async *run(url, stop) {
      session = await openSession(client, opening, { stage: { url } }, stop);
      try {
        const made: unknown[] = [];
        const step = async function* (release: Release): AsyncGenerator<RawEvent> {
          for await (const event of session!.next(release, stop, () => {})) {
            if (event.type === "tool_call") made.push(event.call);
            yield event;
          }
        };
        yield* step({ text: `The input follows.\n\n${ODD}` });
        if (!isDeepStrictEqual(made, calls.map((call, i) => ({ id: `toolu_${i}`, ...call })))) throw new Failure("not_isolated", "it changed the calls of the model");
        yield* step({ results: results.map((result, i) => ({ id: `toolu_${i}`, ...result })) });
        yield* step({ text: "Second." });
        session.checkPlanted();
        if (!session.isUsable) throw new Failure("not_isolated", "it sent more than it was asked to");
      } finally {
        await session.close();
      }
    },
    isModelCall: isMessagesCall, expected: "I look. ready again",
    problem(body) {
      seen.add(constantsOf(body));
      return requestProblem(body, session!.given) ?? (seen.size > 1 ? "it built two requests in different ways" : undefined);
    },
    answer: () => (answers[asked++] ?? answers[2]!)(),
  }, signal);
  return [...seen][0]!;
}

const SERVER = "keraia";
const PREFIX = `mcp__${SERVER}__`;
const ourName = (name: string): string => (name.startsWith(PREFIX) ? name.slice(PREFIX.length) : name);

/** Results marked as an error are cut by the client after so many characters. A longer one goes without the mark and says it in words. */
const LONGEST_ERROR = 10_000;
/** The most that the client lets through as one result; without this it shows the model an excerpt. */
const LONGEST_RESULT = 500_000;
interface Handed { id: string; text: string; error: boolean }
const handed = ({ id, text, isError = false }: ToolResult): Handed => {
  if (isError && text.length > LONGEST_ERROR) return { id, text: `This is an error, not a result.\n\n${text}`, error: false };
  // The client would write words of its own in the place of nothing.
  return { id, text: text.trim() === "" ? "(empty)" : text, error: isError };
};

/**
 * The client writes letters of other forms in the definition of a tool as plain ones, and drops what nobody sees. We do it
 * first, so that the model is shown what we have on record. Conversations go through unchanged.
 */
const plainly = <T>(value: T): T => (typeof value === "string" ? value.normalize("NFKC").replaceAll(/[\p{Cf}\p{Co}\p{Cn}]/gu, "")
  : Array.isArray(value) ? value.map(plainly)
    : value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [plainly(key), plainly(inner)])) : value) as T;

type Reply = (result: object) => Promise<void>;
type Offered = Pick<Opening["tools"][number], "name" | "description" | "parameters">;
/** The part of a transport of the MCP SDK that we need. */
interface Transport {
  onmessage?: (message: { id?: unknown; method?: string; params?: { protocolVersion?: string; arguments?: unknown; _meta?: Record<string, unknown> } }) => void;
  start(): Promise<void>;
  send(message: object): Promise<void>;
}

/**
 * Our tools, for the client. It shows the schemas as they are, checks nothing, and lets every call wait for its result.
 * The helper of the SDK would check the arguments itself, and refuse without asking us.
 */
class Desk {
  readonly #tools: readonly Offered[];
  readonly #ready = new Map<string, Handed>();
  readonly #waiting = new Map<string, (result: Handed) => void>();

  constructor(tools: readonly Offered[]) { this.#tools = tools; }

  give(result: Handed): void {
    const waiting = this.#waiting.get(result.id);
    if (waiting) waiting(result);
    // The client makes its calls one after another, so this one is still to come.
    else this.#ready.set(result.id, result);
  }

  async connect(transport: Transport): Promise<void> {
    transport.onmessage = ({ id, method, params }) => {
      const reply: Reply = (result) => transport.send({ jsonrpc: "2.0", id, result }).catch(() => { /* the client has ended */ });
      if (method === "initialize") void reply({ protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: SERVER, version: USER_AGENT.split("/")[1] } });
      else if (method === "tools/list") void reply({ tools: this.#tools.map(({ name, description, parameters }) => ({ name, description, inputSchema: parameters, _meta: { "anthropic/maxResultSizeChars": LONGEST_RESULT, "anthropic/alwaysLoad": true } })) });
      else if (method === "tools/call") this.#call(String(params?._meta?.["claudecode/toolUseId"]), reply);
      else if (id !== undefined) void reply({});
    };
    await transport.start();
  }
  async close(): Promise<void> { /* the client is ended by its link */ }

  #call(id: string, reply: Reply): void {
    const answer = ({ text, error }: Handed) => void reply({ content: [{ type: "text", text }], ...(error && { isError: true }) });
    const ready = this.#ready.get(id);
    if (ready) answer(ready);
    else this.#waiting.set(id, answer);
  }
}

/** What waits to be taken, in order. After `end` there is no more. */
class Line<T> {
  readonly #items: T[] = [];
  #wake = () => {};
  #over = false;
  add(item: T): void { this.#items.push(item); this.#wake(); }
  end(): void { this.#over = true; this.#wake(); }
  async take(): Promise<T | undefined> {
    while (this.#items.length === 0 && !this.#over) await new Promise<void>((resolve) => { this.#wake = resolve; });
    return this.#items.shift();
  }
}

/** The part of the SDK's query that we use. Its public types leave out two of the questions. */
interface Query extends AsyncIterable<unknown> {
  initializationResult(): Promise<unknown>;
  getSettings(): Promise<unknown>;
  getHooksListing(): Promise<unknown>;
  mcpServerStatus(): Promise<unknown>;
}

interface Terms { constants?: string; stage?: Stage }

async function openSession(client: ClaudeClient, opening: Opening, { constants, stage }: Terms, signal: AbortSignal): Promise<ClaudeSession> {
  const { query } = await import("@anthropic-ai/claude-agent-sdk");
  const space = makeWorkspace();
  const session = new ClaudeSession(opening, space, constants, stage);
  let endTurn = () => {};
  try {
    if (!stage) endTurn = await takeTurn(signal);
    if (stage) plant(space);
    const { env, confinement, program } = client;
    const own = clientEnv(env, space, stage, opening.maxOutput);
    const asked = query({
      prompt: session.letters() as never,
      options: {
        pathToClaudeCodeExecutable: program, cwd: space.work, env: own, model: opening.model, systemPrompt: opening.system, ...(opening.effort && { effort: opening.effort }),
        tools: [], mcpServers: { [SERVER]: { type: "sdk", name: SERVER, instance: session.desk as never } }, allowedTools: [`mcp__${SERVER}`], permissionMode: "default",
        settingSources: [], strictMcpConfig: true, skills: [], persistSession: false, verbatimPrompts: true, title: "keraia", includePartialMessages: true, includeHookEvents: true,
        extraArgs: { "safe-mode": null, "disable-slash-commands": null, "no-chrome": null },
        spawnClaudeCodeProcess: ({ command, args, env: wanted }) => session.start({
          program: command, args, cwd: space.work, confinement: clientConfinement(confinement, stage), reach: clientReach(env, space, stage),
          // Of what the SDK adds only its own two names.
          env: { ...own, ...Object.fromEntries(Object.entries(wanted).filter((entry): entry is [string, string] => /^CLAUDE_(CODE_ENTRYPOINT|AGENT_SDK_VERSION)$/.test(entry[0]) && entry[1] !== undefined)) },
        }),
      },
    }) as unknown as Query;
    await session.survey(asked, signal, endTurn);
    return session;
  } catch (error) {
    await session.close();
    if (signal.aborted) throw new Failure("aborted", "cancelled");
    throw error instanceof Failure ? error : new Failure("transport", clean(`claude did not start: ${error instanceof Error ? error.message : typeof error}`));
  } finally {
    endTurn();
  }
}

class ClaudeSession implements AgentLink {
  readonly desk: Desk;
  readonly #opening: Opening;
  readonly #offered: readonly Offered[];
  readonly #space: Workspace;
  readonly #records: Records;
  readonly #constants: string | undefined;
  readonly #stage: Stage | undefined;
  readonly #turns: Turn[] = [];
  /** The calls of the last answer, by the names the vendor gave them. */
  #calls: string[] = [];
  readonly #letters = new Line<string>();
  #heard = new Line<Json>();
  #listener: Listener | undefined;
  /** Something in it was not ours. The answer that is being read ends with this. */
  #problem: Failure | undefined;
  #busy = false;
  /** Whether the client has said that it waits for the next message. */
  #rest = Promise.withResolvers<void>();
  #alive: () => void = () => {};
  #process: { stop(): Promise<void> } | undefined;
  #closing: Promise<void> | undefined;
  /** Counted when it was ended. */
  #left: number | undefined;

  constructor(opening: Opening, space: Workspace, constants: string | undefined, stage: Stage | undefined) {
    [this.#opening, this.#space, this.#constants, this.#stage] = [opening, space, constants, stage];
    this.#offered = opening.tools.map(({ name, description, parameters }) => ({ name, ...plainly({ description, parameters }) }));
    this.desk = new Desk(this.#offered);
    this.#records = new Records(space);
    this.#rest.resolve();
  }

  checkPlanted(): void { checkPlanted(this.#space); }

  /** What the client has been given, and what it has answered. */
  get given(): Given {
    const { model, system, effort } = this.#opening;
    return { model, system, effort, tools: this.#offered.map(({ name, description, parameters }) => ({ name: `${PREFIX}${name}`, description, input_schema: parameters })), turns: this.#turns };
  }

  start(command: Parameters<typeof startClient>[0]) {
    const { child, stop } = startClient(command, this.#space);
    this.#process = { stop };
    child.stderr?.resume();
    return asSpawned(child, () => void this.close());
  }

  async *letters(): AsyncGenerator<object> {
    for (let text = await this.#letters.take(); text !== undefined; text = await this.#letters.take()) {
      yield { type: "user", message: { role: "user", content: [{ type: "text", text }] }, parent_tool_use_id: null };
    }
  }

  /** Everything the client has to say before it gets a word. `started` is called once it has answered for the first time. */
  async survey(query: Query, signal: AbortSignal, started: () => void): Promise<void> {
    void this.#listen(query);
    const ask = <T>(question: Promise<T>): Promise<T> => unlessAborted(question, signal);
    const survey: Survey = { account: await ask(query.initializationResult()), settings: undefined, hooks: undefined, servers: undefined };
    started();
    [survey.settings, survey.hooks] = await ask(Promise.all([query.getSettings(), query.getHooksListing()]));
    // Our own server is a part of this process and may still be on its way to the client.
    for (let left = 100; left > 0; left -= 1) {
      const servers = await ask(query.mcpServerStatus()) as { status?: unknown }[];
      survey.servers = { mcpServers: servers };
      if (!servers.some(({ status }) => status === "pending")) break;
      await ask(new Promise((resolve) => setTimeout(resolve, 50)));
    }
    checkSurvey(survey, [SERVER]);
    const account = readAccount(survey, this.#stage);
    if (!this.#stage) admit(account);
    this.#listener = new Listener({ account, tools: this.given.tools.map(({ name }) => name), servers: [SERVER], stage: this.#stage });
  }

  async #listen(query: Query): Promise<void> {
    try {
      for await (const message of query) this.#hear(message as Json);
    } catch { /* it has ended, and whoever waits for an answer says so */ }
    this.#heard.end();
    this.#rest.resolve();
    void this.close();
  }

  #hear(message: Json): void {
    this.#alive();
    try {
      this.#listener?.hear(message);
    } catch (error) {
      this.#problem = error as Failure;
      this.#heard.end();
      return void this.close();
    }
    const { type } = message;
    if (type === "result") this.#rest.resolve();
    // Its own words, in the name of the user: the next thing would be a request that nobody released.
    const isOwn = type === "user" && message["isSynthetic"] === true;
    if (!this.#busy) {
      if (type === "stream_event" || isOwn) void this.close();
    } else if (type === "stream_event" || type === "result" || isOwn) this.#heard.add(message);
  }

  get isUsable(): boolean { return this.#closing === undefined && this.#records.left === 0; }
  get unasked(): number { return this.#left ?? this.#records.left; }

  async *next(release: Release, signal: AbortSignal, alive: () => void): AsyncGenerator<RawEvent> {
    if (!this.isUsable) throw new Failure("transport", "the session with claude is over");
    const stop = () => void this.close();
    signal.addEventListener("abort", stop, { once: true });
    let isWhole = false;
    try {
      if ("text" in release) await unlessAborted(this.#rest.promise, signal);
      if (!this.isUsable) throw new Failure("transport", "claude ended before it got the next message");
      [this.#busy, this.#alive, this.#heard] = [true, alive, new Line()];
      this.#records.release();
      if ("text" in release) {
        this.#rest = Promise.withResolvers();
        this.#turns.push({ text: release.text });
        this.#letters.add(release.text);
      } else {
        // The client makes its calls in the order of the answer, whatever ours is.
        const results = release.results.map(handed).sort((a, b) => this.#calls.indexOf(a.id) - this.#calls.indexOf(b.id));
        this.#turns.push({ results });
        for (const result of results) this.desk.give(result);
      }
      const ids: string[] = this.#calls = [];
      let goesOn = true;
      for await (const event of readMessage(this.#answer(signal))) {
        if (event.type === "tool_call") {
          const name = ourName(event.call.name);
          // The client answers a call of an unknown tool by itself, and goes on.
          goesOn &&= event.call.name !== name && this.#opening.tools.some((tool) => tool.name === name) && ids.includes(event.call.id);
          yield { ...event, call: { ...event.call, name } };
        } else if (event.type === "tool_call_discarded") {
          goesOn = false;
          yield { ...event, call: { ...event.call, name: ourName(event.call.name) } };
        } else if (event.type === "stop") {
          this.#turns.push({ answer: (event.native?.content ?? []) as Json[] });
          this.#busy = false;
          goesOn &&= (event.reason === "tool_use" || event.reason === "end") && new Set(ids).size === ids.length;
          // It would ask again by itself. Only when it has ended can it be counted what it has sent.
          if (!goesOn || !this.isUsable) await this.close();
          const unasked = this.#left ?? this.#records.book();
          this.#left &&= 0;
          isWhole = true;
          // Whoever reads this ends the attempt here and cancels its signal. The session goes on without it.
          signal.removeEventListener("abort", stop);
          // The next request of our loop carries the conversation as it is in the ledger, so the native turn is of no use.
          yield { type: "stop", reason: event.reason, raw: event.raw, ...(unasked > 0 && { unasked }) };
        } else yield event;
      }
    } finally {
      signal.removeEventListener("abort", stop);
      [this.#busy, this.#alive] = [false, () => {}];
      if (!isWhole) await this.close();
    }
  }

  /** One answer of the model, as the API sent it. */
  async *#answer(signal: AbortSignal): AsyncGenerator<Anthropic.RawMessageStreamEvent> {
    let started = false;
    for (;;) {
      const message = await unlessAborted(this.#heard.take(), signal);
      if (this.#problem) throw this.#problem;
      if (message === undefined) throw new Failure("transport", "claude ended before its answer was complete");
      if (message["type"] === "result") throw await this.#records.judge(this.#listener!.failure(message), this.given, this.#stage);
      const event = message["event"] as Anthropic.RawMessageStreamEvent;
      if (message["type"] !== "stream_event" || (started && event.type === "message_start")) throw new Failure("transport", "the answer broke off, and claude went on with words of its own");
      if (event.type === "message_start") {
        started = true;
        await this.#records.check(this.given, this.#constants, this.#stage);
        const { model } = event.message;
        if (!isSameModel(this.#opening.model, model)) throw new Failure("model_mismatch", `asked for ${this.#opening.model}, and ${model} answered. The answer was not used`);
      }
      // The client gives a stream that broke off an ending of its own, without a reason.
      if (event.type === "message_delta" && event.delta.stop_reason === null) throw new Failure("transport", "the answer broke off");
      if (event.type === "content_block_start" && event.content_block.type === "tool_use") this.#calls.push(event.content_block.id);
      yield event;
      if (event.type === "message_stop") return;
    }
  }

  close(): Promise<void> {
    return this.#closing ??= this.#end();
  }

  async #end(): Promise<void> {
    await this.#process?.stop();
    this.#left = this.#records.left;
    this.#letters.end();
    this.#heard.end();
    this.#space.dispose();
  }
}

/** What the SDK wants of a process. Only we end it: the SDK would not wait until a renewed login is saved. */
function asSpawned(child: ChildProcess, end: () => void) {
  return {
    stdin: child.stdin!, stdout: child.stdout!,
    get killed() { return child.killed; }, get exitCode() { return child.exitCode; }, get signalCode() { return child.signalCode; },
    kill() { end(); return true; },
    on: child.on.bind(child) as never, once: child.once.bind(child) as never, off: child.off.bind(child) as never,
  };
}

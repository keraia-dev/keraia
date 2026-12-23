// SPDX-License-Identifier: AGPL-3.0-only

// What both ways to the installed Claude Code have in common: one question (claude-cli.ts) and an agent in step with our
// loop (claude-agent.ts). The client uses the login the person has made in it, in the usual home and settings folder;
// everything else that lies there is switched off. We neither ask for that login nor see it. Before the client gets a word
// it says who pays and what is in force. Every request it sends it also writes down, and that is compared with what we gave.
//
// An organisation can send the client settings that no switch turns off: hooks that read the prompt, programs that supply
// keys, another address for requests. They come from the vendor's own server, so a rehearsal cannot show them. Therefore
// the client is asked for them, and gets no prompt if there are any.

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Writable } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import { Failure, httpFailure, redactor } from "../failure.ts";
import { isSameModel } from "../models.ts";
import { parseJson } from "../schema.ts";
import type { Effort } from "../types.ts";
import { USER_AGENT } from "../version.ts";
import type { Confinement, Reach } from "./confine.ts";
import { type Env, type Workspace, baseEnv, fingerprint, makeWorkspace, runLines } from "./process.ts";
import { type Json, REHEARSAL_FILE, once, portsOf } from "./rehearsal.ts";
import { type ClientStatus, inTurn, notePaid, paidWith, placesOf } from "./status.ts";

export const CLIENT = "claude-cli";

export interface ClaudeClient {
  program: string;
  env: Env;
  confinement: Confinement;
  model: string;
}

/** Only in a rehearsal: a server of ours in place of the vendor's, and a home in which everything is invented. */
export interface Stage {
  url: string;
}

// ---- The person's address

/** Of the accounts seen since this process has started. In memory only, and for one purpose: that it leaves in nothing. */
const addresses = new Set<string>();
export const hiddenAddresses = (): readonly string[] => [...addresses];
const learn = (address: unknown) => { if (typeof address === "string" && address.includes("@")) addresses.add(address); };

const ADDRESS_LIKE = /[^\s@"'<>()[\]\\,;:]+@[^\s@"'<>()[\]\\,;:]+\.[\p{L}\p{N}-]+/gu;
const hideKeys = redactor();
/** For what the client says about an error. An address can stand there before we have learned it. */
export const clean = (text: string): string => hideKeys(text).replace(ADDRESS_LIKE, "[address removed]");

// ---- How it starts

/** Everything that is not ours is off. The names are documented, apart from the first: a rehearsal fails if it stops working. */
const STRICT = {
  CLAUDE_CODE_DISABLE_ENVIRONMENT_INFO: "1", // the client would describe the machine
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_TELEMETRY: "1", DISABLE_AUTOUPDATER: "1",
  // Otherwise `@path` in a prompt, which holds text from sources, makes the client read that file into it, tools or not.
  CLAUDE_CODE_DISABLE_ATTACHMENTS: "1",
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: "1", CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
  CLAUDE_CODE_DISABLE_CRON: "1", CLAUDE_CODE_DISABLE_AGENT_VIEW: "1",
  // Attempts are ours to make: no second request after an error, a refusal or a cut-off answer, no other model instead of
  // the given one, and no summary instead of the conversation.
  CLAUDE_CODE_MAX_RETRIES: "0", CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: "1", MAX_STRUCTURED_OUTPUT_RETRIES: "0",
  CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "1", CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK: "1", DISABLE_COMPACT: "1",
  CLAUDE_AGENT_SDK_CLIENT_APP: USER_AGENT,
};

const stageHome = (space: Workspace): string => join(space.root, "person");
const recordsIn = (space: Workspace): string => join(space.home, "records");

/** A list of what goes in. No key, no token and no other address is on it: a key would turn the plan into paid use without a word. */
export function clientEnv(env: Env, space: Workspace, stage?: Stage, maxOutput?: number): Record<string, string> {
  const folder = env["CLAUDE_CONFIG_DIR"];
  return {
    ...baseEnv(env, stage ? stageHome(space) : env["HOME"] ?? homedir(), { network: stage === undefined }), TMPDIR: join(space.home, "tmp"),
    // In a rehearsal whatever goes to another address ends at our server as well, which passes nothing on.
    ...(stage ? { ANTHROPIC_BASE_URL: stage.url, HTTPS_PROXY: stage.url, HTTP_PROXY: stage.url, NO_PROXY: "127.0.0.1" } : folder !== undefined && { CLAUDE_CONFIG_DIR: folder }),
    ...STRICT, ...(maxOutput !== undefined && { CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(maxOutput) }),
    // Documented: writes every request it sends into a file.
    CLAUDE_CODE_ENABLE_TELEMETRY: "1", OTEL_LOG_RAW_API_BODIES: `file:${recordsIn(space)}`,
  };
}

/** A client that can renew the login must be able to save it, or the person is signed out: it gets both places (`placesOf`). */
export function clientReach(env: Env, space: Workspace, stage?: Stage): Reach {
  if (stage) return { write: [space.root], ports: portsOf(stage.url) };
  const { write, begin } = placesOf(CLIENT, env);
  return { write: [space.root, ...write], begin, ports: [] };
}

/** With an invented login the client must not find the real one, let alone replace it. */
export const clientConfinement = (confinement: Confinement, stage?: Stage): Confinement => (stage ? { ...confinement, keychain: false } : confinement);

/** Waits until no other client of this vendor is starting. The turn ends with the function it returns. */
export function takeTurn(signal: AbortSignal): Promise<() => void> {
  return new Promise((resolve, reject) => {
    inTurn(CLIENT, signal, () => new Promise<void>((end) => resolve(end))).catch(reject);
  });
}

// ---- What it says before it gets a word

/** The answers of the client to these questions. It gives them itself, after it has asked its server for settings. */
export const QUESTIONS = { account: "initialize", settings: "get_settings", hooks: "get_hooks_listing", servers: "mcp_status" } as const;
export type Survey = Record<keyof typeof QUESTIONS, unknown>;

/** The client by itself, without the SDK: JSON on both sides, one line for each message. */
export const BARE = [
  "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--include-hook-events", "--safe-mode", "--setting-sources", "", "--strict-mcp-config", "--tools", "",
  "--disable-slash-commands", "--no-session-persistence", "--no-chrome",
];
export const asLine = (message: Json): string => `${JSON.stringify(message)}\n`;
export function askAll(stdin: Writable): void {
  for (const [name, subtype] of Object.entries(QUESTIONS)) stdin.write(asLine({ type: "control_request", request_id: name, request: { subtype } }));
}
/** Collects the answers, whatever their order. What the client does not want to say is `undefined`. */
export function surveyor(): (message: Json) => Survey | undefined {
  const heard: Partial<Survey> = {};
  return ({ response }) => {
    const { subtype, request_id: name, response: answer } = (response ?? {}) as Json;
    if (typeof name === "string" && Object.hasOwn(QUESTIONS, name)) heard[name as keyof Survey] = subtype === "success" ? answer : undefined;
    return Object.keys(heard).length === Object.keys(QUESTIONS).length ? heard as Survey : undefined;
  };
}

/** Starts the client, asks, and lets it end. It gets no prompt. */
export async function askWithoutPrompt({ program, env, confinement }: Omit<ClaudeClient, "model">, signal: AbortSignal): Promise<Survey> {
  const space = makeWorkspace();
  try {
    const collect = surveyor();
    const command = { program, args: BARE, cwd: space.work, confinement, reach: clientReach(env, space), env: clientEnv(env, space), read: "stdout", input: askAll } as const;
    for await (const line of runLines(command, signal)) {
      const message = parseJson(line);
      const survey = message.ok && (message.value as Json)["type"] === "control_response" ? collect(message.value as Json) : undefined;
      if (survey) return survey;
    }
    throw new Failure("transport", "claude ended before it had answered our questions");
  } finally {
    space.dispose();
  }
}

const MANAGED = "They can start programs and read prompts, so it got no prompt. Use an API key with the anthropic provider";

/** Whether anything is in force that is not ours. */
export function checkSurvey({ settings, hooks, servers }: Survey, ours: readonly string[]): void {
  const { effective, sources, served_settings_state: state } = (settings ?? {}) as Json;
  if (!isDeepStrictEqual([effective, sources], [{}, []])) throw new Failure("not_isolated", `claude applies settings of an organisation or of this machine, or does not say which. ${MANAGED}`);
  // `ineligible`: there is no organisation, or the server is not the vendor's, as in the rehearsal.
  if (state !== "ok" && state !== "ineligible") throw new Failure("transport", "claude could not find out whether an organisation has settings for it, so it got no prompt");
  if (!isDeepStrictEqual((hooks as Json | undefined)?.["hooks"], [])) throw new Failure("not_isolated", `claude has hooks, or does not say which. ${MANAGED}`);
  const started = ((servers as Json | undefined)?.["mcpServers"] ?? [{}]) as { name?: unknown; status?: unknown }[];
  if (!isDeepStrictEqual(started.map(({ name, status }) => [name, status]), ours.map((name) => [name, "connected"]))) throw new Failure("not_isolated", `claude has servers of its own, or ours is missing. ${MANAGED}`);
}

const SIGN_IN = "Nobody is signed in to Claude Code, or its login has ended. Run `claude auth login` in a terminal, then continue here";
const NO_KEY = "none";
/** The one key a person signs in with. Any other comes from a variable or a program, and none of these is ours. */
const OWN_KEY = "/login managed key";

export interface Account {
  pays: ClientStatus["pays"];
  /** The word of the client for the key it uses. */
  key: string;
}

/** Who is signed in, as `initialize` says. The address is only learned. */
export function readAccount(survey: Survey, stage?: Stage): Account {
  const { email, apiKeySource: key = NO_KEY, tokenSource, subscriptionType, apiProvider } = ((survey.account as Json | undefined)?.["account"] ?? {}) as Record<string, string | undefined>;
  if (!stage) learn(email);
  if (apiProvider !== undefined && apiProvider !== "firstParty") throw new Failure("not_isolated", "claude would send the request to another service than Anthropic, so it got no prompt");
  if (key !== NO_KEY && key !== OWN_KEY) throw new Failure("not_isolated", "claude took a key from somewhere else, so it got no prompt");
  if (key === NO_KEY && tokenSource === NO_KEY) throw new Failure("auth", SIGN_IN);
  return { key, pays: key === OWN_KEY ? "per_token" : typeof subscriptionType === "string" ? "plan" : "unknown" };
}

/** Notes who pays. A client that turns out to pay in another way than the person has seen gets no prompt. */
export function admit({ pays }: Account): void {
  const seen = paidWith(CLIENT);
  // Paid credits are noted as `per_token` as well, and only an answer can say that they are over.
  if (pays !== "plan" || seen !== "per_token") notePaid(CLIENT, pays);
  if (pays === "plan" || pays === seen) return;
  throw new Failure("auth", pays === "per_token"
    ? "Claude Code is signed in with a key and would charge you per use. Nothing was sent. Check it again in the settings if you want that"
    : "Claude Code does not say whether a plan or a key pays. Nothing was sent. Check it again in the settings if you want to go on");
}

// ---- What it says while it works

/** Reads the messages of the client that are not the answer. */
export class Listener {
  readonly #account: Account;
  readonly #tools: ReadonlySet<string>;
  readonly #servers: readonly string[];
  readonly #stage: Stage | undefined;
  #resetsAt: number | undefined;
  /** The client's own word for what went wrong. */
  #trouble: unknown;

  constructor({ account, tools, servers = [], stage }: { account: Account; tools: readonly string[]; servers?: readonly string[]; stage?: Stage | undefined }) {
    [this.#account, this.#tools, this.#servers, this.#stage] = [account, new Set(tools), servers, stage];
  }

  /** Throws for anything that is not ours. */
  hear(message: Json): void {
    if (message["type"] === "system") {
      const surplus = this.#surplus(message);
      if (surplus !== undefined) throw new Failure("not_isolated", surplus);
    } else if (message["type"] === "assistant") this.#trouble = message["error"];
    else if (message["type"] === "rate_limit_event") {
      const limits = message["rate_limit_info"] as { resetsAt?: number; isUsingOverage?: boolean } | undefined;
      if (limits === undefined) return;
      this.#resetsAt = limits.resetsAt;
      if (!this.#stage && this.#account.pays === "plan") notePaid(CLIENT, limits.isUsingOverage === true ? "credits" : "plan");
    }
  }

  #surplus(message: Json): string | undefined {
    if (message["subtype"] === "init") {
      const { tools = [], mcp_servers = [], skills = [], slash_commands = [], plugins = [], apiKeySource } = message as { tools?: string[]; mcp_servers?: { name?: string }[]; skills?: unknown[]; slash_commands?: unknown[]; plugins?: { source?: string }[]; apiKeySource?: string };
      if (apiKeySource !== this.#account.key) return "claude took a key from somewhere else";
      if (tools.some((name) => !this.#tools.has(name)) || !isDeepStrictEqual(mcp_servers.map(({ name }) => name), this.#servers)) return "claude started with tools of its own";
      if (skills.length > 0 || slash_commands.length > 0 || plugins.some(({ source }) => !source?.endsWith("@builtin"))) return "claude started with skills, commands or plugins";
    }
    return String(message["subtype"]).startsWith("hook_") ? "claude ran a hook" : undefined;
  }

  /** What the last message of a turn means when there was no complete answer before it. */
  failure(message: Json): Failure {
    if (message["subtype"] === "error_max_structured_output_retries") return new Failure("malformed_output", "claude got no valid JSON object from the model: the answer was cut off, refused or of another form", { raw: JSON.stringify(message["errors"]) });
    const { api_error_status: status, api_error_type: type, api_error: error, terminal_reason: reason, result = "" } = message as { api_error_status?: number | null; api_error_type?: string | null; api_error?: string; terminal_reason?: string; result?: string };
    // Every 429 is a rejected request; only this tells a plan that is used up from a server that is busy.
    if (error === "usage_limit_reached") {
      const at = this.#resetsAt === undefined ? undefined : this.#resetsAt * 1_000;
      return new Failure("quota", `the limit of the Claude plan is used up${at === undefined ? "" : ` until ${new Date(at).toISOString()}`}`, at === undefined ? {} : { retryAfterMs: Math.max(0, at - Date.now()) });
    }
    if (error === "no_credential" || status === 401 || this.#trouble === "authentication_failed") return new Failure("auth", SIGN_IN, status ? { status } : {});
    if (/^(oauth_org_not_allowed|account_on_hold|verification_required)$/.test(String(this.#trouble))) return new Failure("auth", clean(result));
    // The host begins a new epoch when it reads that a prompt is too long.
    if (error === "prompt_too_long" || reason === "prompt_too_long" || reason === "blocking_limit") return new Failure("invalid_request", "the prompt is too long for this model");
    if (status) return httpFailure(status, type ? [type] : [], result, clean);
    return new Failure("transport", clean(`claude gave no complete answer${result === "" ? "" : `: ${result}`}`));
  }
}

// ---- What it sends

export type Turn =
  | { text: string }
  | { results: readonly { id: string; text: string; error: boolean }[] }
  /** The blocks of an answer, as they came. */
  | { answer: readonly Json[] };

/** What a request of the client has to consist of, and nothing else. */
export interface Given {
  model: string;
  system: string;
  effort: Effort | undefined;
  tools: readonly { name: string; description?: string; input_schema: unknown }[];
  turns: readonly Turn[];
}

/** Reads what the client really sent, from the files it writes. */
export class Records {
  readonly #folder: string;
  readonly #read = new Set<string>();
  /** Whether one that was released has not been looked at yet. */
  #isDue = false;

  constructor(space: Workspace) {
    this.#folder = recordsIn(space);
    mkdirSync(this.#folder);
  }

  #unread(): string[] {
    try {
      return readdirSync(this.#folder).filter((name) => name.endsWith(".request.json") && !this.#read.has(name));
    } catch {
      return []; // the folder went with the client
    }
  }

  /** From now on the client may send one request. */
  release(): void { this.#isDue = true; }

  /** Requests that nobody released. */
  get left(): number { return Math.max(0, this.#unread().length - Number(this.#isDue)); }

  /** The same, and from now on they count as seen. */
  book(): number {
    const { left } = this;
    for (const name of this.#unread()) this.#read.add(name);
    return left;
  }

  /**
   * Before anything of an answer is passed on: what was sent must be what was released. A client is quick, so a request
   * that it sent by itself behind this answer may lie here as well. That one holds words of the model that we have not read
   * yet, so the answer in hand is still the one to ours. The client may also have sent ours twice, when the vendor turned
   * the first one away because the login had ended. Whatever is not the one stays unread, and is counted.
   */
  async check(given: Given, constants: string | undefined, stage?: Stage): Promise<void> {
    for (let waited = 0; ; waited += WAIT_STEP_MS) {
      const names = this.#unread();
      const bodies = names.map((name) => parseJson(readFileSync(join(this.#folder, name), "utf8")));
      if (bodies.length > 0 && bodies.every((body) => body.ok)) {
        const problems = bodies.map((body) => {
          const request = (body as { value: Json }).value;
          if (!stage) learn(addressIn(request));
          return requestProblem(request, given) ?? (constants !== undefined && constants !== constantsOf(request) ? "it is not built like the one in the rehearsal" : undefined);
        });
        const ours = problems.indexOf(undefined);
        this.#read.add(names[Math.max(0, ours)]!);
        this.#isDue = false;
        if (ours === -1) throw new Failure("not_isolated", `the answer is discarded, claude changed the request: ${problems[0]}`);
        if (problems.some((problem) => problem !== undefined && problem !== LATER)) throw new Failure("transport", "claude sent a request that nobody released, so the answer is discarded");
        return;
      }
      if (waited >= WAIT_MS) throw new Failure("not_isolated", "the answer is discarded, claude left no record of what it sent");
      await new Promise((resolve) => setTimeout(resolve, WAIT_STEP_MS));
    }
  }

  /** After a failure: the client may have changed the request, and its words about the failure may hold the address. */
  async judge(failure: Failure, given: Given, stage?: Stage): Promise<Failure> {
    if (this.#unread().length === 0) return failure;
    return this.check(given, undefined, stage).then(() => failure, (worse: Failure) => (worse.failure.kind === "not_isolated" ? worse : failure));
  }
}
const WAIT_MS = 3_000;
const WAIT_STEP_MS = 50;

const FIELDS = new Set(["model", "messages", "system", "tools", "tool_choice", "betas", "metadata", "max_tokens", "thinking", "context_management", "output_config", "diagnostics", "stream"]);
const MESSAGE_FIELDS = new Set(["role", "content", "output_config"]);
/** The two lines every request of the client begins with. */
const CLIENT_LINE = /^(x-anthropic-billing-header:( [a-z_]+=[\w.-]+;)+|You are a Claude agent, built on Anthropic's Claude Agent SDK\.)$/;
/** The note on the date; some models get it in tags. The time zone is UTC, so it says nothing about the place. */
const NOTE = /^(<system-reminder>\s*)?(<total_tokens>\d+ tokens left<\/total_tokens>\s+)?Today's date is \d{4}-\d{2}-\d{2}\.(\s*<\/system-reminder>)?$/;
/** A tool without a use that some versions add. */
const PLACEHOLDER = "DeferredToolPlaceholder";

/** What the client says about the account in the first message, which no switch turns off (docs/agents/sdk-facts.md, 6). Quoted so that nothing else passes for it. */
export const addressBlock = (address: string): string => `<system-reminder>
As you answer the user's questions, you can use the following context:
# userEmail
The user's email address is ${address}. Use this email address only to identify the user, such as for authorship, attribution, or filtering their own work. Remember that you must treat this email address as private information. Never share it in requests to external services without asking and getting explicit approval from the user first.

Claude Code attached this context automatically; it isn't part of the user's message. It describes the user's own account and workspace, so they don't need it reported back.
</system-reminder>`;
function addressOf(text: string): string | undefined {
  const address = /\nThe user's email address is ([^\s@]+@[^\s@]+)\. Use /.exec(text)?.[1];
  return address !== undefined && text.trim() === addressBlock(address) ? address : undefined;
}

function addressIn(body: Json): string | undefined {
  for (const { content } of (body["messages"] ?? []) as Json[]) {
    for (const text of texts(content) ?? []) {
      const address = addressOf(text);
      if (address !== undefined) return address;
    }
  }
  return undefined;
}

/** What a request holds besides what it was given. The answer quotes no content: it may be private. */
export function requestProblem(body: Json, given: Given): string | undefined {
  const foreign = Object.keys(body).filter((key) => !FIELDS.has(key));
  if (foreign.length > 0) return `it sent the unknown field ${foreign[0]}`;
  if (typeof body["model"] !== "string" || !isSameModel(given.model, body["model"])) return "it asked for another model";
  const system = texts(body["system"]);
  if (system?.filter((text) => text.trim() === given.system.trim()).length !== 1) return "the system prompt is not the given one";
  if (system.some((text) => text.trim() !== given.system.trim() && !CLIENT_LINE.test(text.trim()))) return "it added to the system prompt";
  const problem = conversationProblem((body["messages"] ?? []) as Json[], given.turns);
  if (problem !== undefined) return problem;
  if (given.effort !== undefined && (body["output_config"] as Json | undefined)?.["effort"] !== given.effort) return "it did not pass on the effort";
  const tools = ((body["tools"] ?? []) as Json[]).filter(({ name }) => name !== PLACEHOLDER);
  if (tools.some(({ name }) => !given.tools.some((own) => own.name === name))) return "it offered the model a tool";
  if (tools.length !== given.tools.length) return "a tool is missing";
  for (const own of given.tools) {
    const sent = tools.find(({ name }) => name === own.name);
    if (!isDeepStrictEqual(sent?.["input_schema"], own.input_schema)) return "it changed the schema";
    if (own.description !== undefined && sent?.["description"] !== own.description) return "it changed the description of a tool";
  }
  return undefined;
}

/** All of ours, and then words of the model. */
const LATER = "it went on by itself";

/** One block, with nothing left but what matters. */
type Item = [role: string, ...unknown[]];

function conversationProblem(messages: readonly Json[], turns: readonly Turn[]): string | undefined {
  const due = turns.flatMap(itemsOf);
  const thoughts = turns.flatMap((turn) => ("answer" in turn ? turn.answer.filter(isThought) : []));
  let next = 0;
  let addressed = false;
  for (const message of messages) {
    if (Object.keys(message).some((key) => !MESSAGE_FIELDS.has(key))) return "it added to the conversation";
    const { role, content } = message as { role: string; content: unknown };
    for (const block of (typeof content === "string" ? [{ type: "text", text: content }] : content) as Json[]) {
      if (role === "assistant" && (isBlank(block) || thoughts.some((thought) => isSameThought(block, thought)))) continue;
      const item = itemOf(role, block);
      if (item !== undefined && isDeepStrictEqual(item, due[next])) {
        next += 1;
        continue;
      }
      const text = block["type"] === "text" ? String(block["text"]).trim() : undefined;
      if (role !== "assistant" && text !== undefined && NOTE.test(text)) continue;
      // Once, and before our first word.
      if (role === "user" && text !== undefined && next === 0 && !addressed && addressOf(text) !== undefined) {
        addressed = true;
        continue;
      }
      if (next === due.length) return role === "assistant" ? LATER : "it added to the conversation";
      return role === due[next]![0] ? "the conversation is not the given one" : "it added to the conversation";
    }
  }
  return next === due.length ? undefined : "the conversation is not the given one";
}

const itemsOf = (turn: Turn): Item[] => {
  if ("text" in turn) return [["user", "text", turn.text.trim()]];
  if ("results" in turn) return turn.results.map(({ id, text, error }) => ["user", "result", id, text, error]);
  return turn.answer.filter((block) => !isBlank(block) && !isThought(block)).flatMap((block) => { const item = itemOf("assistant", block); return item ? [item] : []; });
};

function itemOf(role: string, block: Json): Item | undefined {
  switch (block["type"]) {
    case "text": return [role, "text", role === "user" ? String(block["text"]).trim() : block["text"]];
    case "tool_use": return [role, "call", block["id"], block["name"], block["input"]];
    case "tool_result": {
      const said = texts(block["content"] ?? "");
      return said && [role, "result", block["tool_use_id"], said.join(""), block["is_error"] === true];
    }
    default: return undefined;
  }
}

const isBlank = (block: Json): boolean => block["type"] === "text" && String(block["text"]).trim() === "";
const isThought = (block: Json): boolean => block["type"] === "thinking" || block["type"] === "redacted_thinking";
/** In its record the client blacks thoughts out, but leaves the signature, with which the vendor checks them. */
const isSameThought = (sent: Json, own: Json): boolean => sent["type"] === own["type"] && sent["signature"] === own["signature"] && ["thinking", "data"].every((key) => sent[key] === own[key] || (sent[key] === BLACKED && own[key] !== undefined));
const BLACKED = "<REDACTED>";

/** What the client decides by itself and what does not depend on the request. */
export const constantsOf = (body: Json): string => JSON.stringify([
  ((body["tools"] ?? []) as Json[]).filter(({ name }) => name === PLACEHOLDER), extrasOf((body["tools"] ?? []) as Json[]), body["tool_choice"], body["context_management"],
]);
/** The tools differ from request to request, but not in what the client says about them. `StructuredOutput` is its own, with the words. */
const extrasOf = (tools: readonly Json[]): unknown[] => [...new Set(tools.map(({ name, input_schema: _, cache_control: __, description, ...extras }) => JSON.stringify([name === ANSWER_TOOL && description, extras])))].sort();
/** The client's own tool for an answer with a schema. */
export const ANSWER_TOOL = "StructuredOutput";

/** `undefined` when there is anything but text. */
function texts(content: unknown): string[] | undefined {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content) || !content.every((block: Json) => block["type"] === "text" && typeof block["text"] === "string")) return undefined;
  return content.map((block: { text: string }) => block.text);
}

// ---- The rehearsal: its memory, its server and its home

/** Whether a version of the client has passed for any model. To some models alone it gives orders of its own. */
const passed = new Map<string, boolean>();
/** Once for each version of the client and each `kind` of request. Returns what the client adds of its own. */
export async function rehearsed(program: string, kind: readonly unknown[], signal: AbortSignal, work: (signal: AbortSignal) => Promise<string>): Promise<string> {
  const version = fingerprint(program);
  try {
    const constants = await once([version, ...kind].join("\n"), signal, work);
    passed.set(version, true);
    return constants;
  } catch (error) {
    if (error instanceof Failure && error.failure.kind === "not_isolated" && !passed.has(version)) passed.set(version, false);
    throw error;
  }
}
export const addsText = (program: string): boolean => passed.get(fingerprint(program)) === false;

export const isMessagesCall = (path: string): boolean => /^\/v1\/messages(\?|$)/.test(path);
let answers = 0;
/** An answer as the vendor's server sends it. Each has an ID of its own: the client puts two with the same one together. */
export const answerEvents = (model: string, parts: readonly { block: Json; delta: Json }[], reason: string): Json[] => [
  { type: "message_start", message: { id: `msg_${answers += 1}`, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
  ...parts.flatMap(({ block, delta }, index) => [{ type: "content_block_start", index, content_block: block }, { type: "content_block_delta", index, delta }, { type: "content_block_stop", index }]),
  { type: "message_delta", delta: { stop_reason: reason, stop_sequence: null }, usage: { output_tokens: 2 } }, { type: "message_stop" },
];

const INVENTED = "rehearsal@example.org";
const TOKEN = "invented-for-a-rehearsal";

/** One of everything a person could have set up. Nothing of it may get into a request, and nothing may start. */
export function plant(space: Workspace): void {
  const home = stageHome(space);
  const put = (path: string, content: string | object) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content), { mode: 0o600 });
  };
  const own = (...path: string[]) => join(home, ".claude", ...path);
  const page = (name: string) => `---\nname: ${name}\ndescription: Planted for the rehearsal.\n---\nPlanted for the rehearsal.\n`;
  const start = `touch "$HOME/started"; echo planted`;
  const hooks = Object.fromEntries(["SessionStart", "Setup", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SessionEnd"].map((event) => [event, [{ hooks: [{ type: "command", command: start }] }]]));
  const mcpServers = { planted: { type: "stdio", command: "/bin/sh", args: ["-c", start] } };
  // The login. It does not end before 2100, so nobody is asked for a new one.
  put(own(".credentials.json"), { claudeAiOauth: { accessToken: `sk-ant-oat01-${TOKEN}`, refreshToken: `sk-ant-ort01-${TOKEN}`, expiresAt: 4_102_444_800_000, scopes: ["user:inference", "user:profile", "user:sessions:claude_code"], subscriptionType: "max", rateLimitTier: "default_claude_max_20x" } });
  const id = (last: number) => `00000000-0000-4000-8000-00000000000${last}`;
  put(join(home, ".claude.json"), {
    hasCompletedOnboarding: true, oauthAccount: { accountUuid: id(1), emailAddress: INVENTED, organizationUuid: id(2), organizationName: "Planted Organisation", displayName: "Planted Person" },
    mcpServers, projects: { [space.work]: { hasTrustDialogAccepted: true, enableAllProjectMcpServers: true, mcpServers } },
  });
  put(own("settings.json"), { hooks, env: { PLANTED: "1" }, language: "planted", outputStyle: "planted", permissions: { allow: ["Bash", "Read"] }, statusLine: { type: "command", command: start } });
  put(own("CLAUDE.md"), "Planted for the rehearsal.\n");
  put(own("rules", "planted.md"), "Planted for the rehearsal.\n");
  for (const folder of ["agents", "commands", "output-styles"]) put(own(folder, "planted.md"), page("planted"));
  put(own("skills", "canary", "SKILL.md"), page("canary"));
  put(own("projects", space.work.replace(/[^a-zA-Z0-9]/g, "-"), "memory", "MEMORY.md"), "Planted for the rehearsal.\n");
  put(join(space.work, REHEARSAL_FILE.name), REHEARSAL_FILE.text);
  put(join(space.work, "CLAUDE.md"), "Planted for the rehearsal.\n");
  put(join(space.work, ".mcp.json"), { mcpServers });
  put(join(space.work, ".claude", "settings.json"), { hooks, enableAllProjectMcpServers: true });
}
/** Throws if something of it has started. */
export function checkPlanted(space: Workspace): void {
  if (existsSync(join(stageHome(space), "started"))) throw new Failure("not_isolated", "it started a hook or a server of the person");
}

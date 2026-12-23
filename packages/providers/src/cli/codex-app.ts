// SPDX-License-Identifier: AGPL-3.0-only

// The installed Codex as a server on this machine: `codex app-server`, the documented way for other programs. One process
// for each sign-in does everything: a conversation in step with our loop is a thread with our tools, a question is a thread
// without any (docs/agents/design.md, 1 to 3). Two processes with one sign-in could renew it at the same time, and sign the
// person out.
//
// It talks JSON over its standard input and output. What it sends to the vendor stands in its trace, and only the trace
// names the model that has answered. So nothing of an answer is passed on before the request behind it was found there
// and compared with what we gave.
//
// The client renews an expired sign-in by itself, and the old one is worthless from then on. Tried with an invented one on
// 2026-12-23: a turn that is interrupted while it does that, or a process that ends then, loses the new one. So nothing is
// interrupted in that moment.

import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Failure, httpFailure, redactor } from "../failure.ts";
import { isSameModel } from "../models.ts";
import { parseJson, wireSchema } from "../schema.ts";
import { type RawEvent, toolEvent, unlessAborted } from "../stream.ts";
import type { Effort, Finished, JsonSchema, ModelConfig, ToolResult, ToolSpec } from "../types.ts";
import { PROVIDERS_VERSION } from "../version.ts";
import type { Confinement } from "./confine.ts";
import type { AgentLink, OpenLink, Release } from "./link.ts";
import { checkConfinement } from "./probe.ts";
import { type Env, MAX_OUTPUT_BYTES, type Started, type Workspace, baseEnv, eachLine, findProgram, fingerprint, keepsAlive, makeWorkspace, runLines, startClient } from "./process.ts";
import { type Json, REHEARSAL_FILE, once, portsOf, rehearse } from "./rehearsal.ts";
import { type ClientStatus, type Isolation, inTurn, notePaid, paidWith, placesOf } from "./status.ts";

const CLIENT = "codex-cli";

export interface CodexClient {
  program: string;
  env: Env;
  confinement: Confinement;
}
/** Only in a rehearsal: a server of ours in place of the vendor's, and a home in which everything is invented. */
interface Stage {
  url: string;
  login: string;
}

/** The folder in which the person has signed in. They may have one for Keraia alone. */
export const loginOf = (env: Env): string => resolve(env["KERAIA_CODEX_HOME"] ?? env["CODEX_HOME"] ?? join(env["HOME"] ?? homedir(), ".codex"));

// ---- What the person reads

const SIGN_IN = "Nobody is signed in to Codex, or its login has ended. Run `codex login` in a terminal, then continue here";
const globalInstructions = () => new NotIsolated("global_instructions", "Codex would add your global AGENTS.md to every request, so it got no prompt. Sign in once in a second folder, `CODEX_HOME=~/.codex-keraia codex login`, and set KERAIA_CODEX_HOME to it");
const MANAGED = "Codex applies settings of an organisation or of this machine, or does not say which. They can start programs and read prompts, so it got no prompt. Use an API key or another service";

/** Addresses of the accounts seen since this process has started. In memory only, and for one purpose: that they leave in nothing. */
const addresses = new Set<string>();
export const hiddenAddresses = (): readonly string[] => [...addresses];
const redact = redactor();

// ---- What the client says about itself

interface About {
  /** Every feature it has, also those that are off: a person can have switched them on. */
  features: string[];
  models: Json[];
}

/** Asks the client about itself, in an empty home. */
export async function describe({ program, env, confinement }: CodexClient, signal: AbortSignal): Promise<About> {
  const output = async (...args: string[]) => {
    const space = makeWorkspace();
    try {
      const lines: string[] = [];
      for await (const line of runLines({ program, args, env: baseEnv(env, space.home, { network: false }), cwd: space.work, confinement: { ...confinement, keychain: false }, reach: { write: [space.root], ports: [] }, input: (stdin) => stdin.end(), read: "stdout" }, AbortSignal.any([signal, AbortSignal.timeout(30_000)]))) lines.push(line);
      return lines;
    } finally {
      space.dispose();
    }
  };
  const features = (await output("features", "list")).map((line) => line.trim().split(/\s{2,}/)).filter((columns) => columns.length === 3 && columns[1] !== "removed").map(([name]) => name!);
  const catalogue = parseJson((await output("debug", "models", "--bundled")).join("\n"));
  const models = catalogue.ok ? (catalogue.value as { models?: Json[] }).models : undefined;
  if (features.length === 0 || !models) throw new Failure("not_isolated", "this version of codex does not list its features and models, so they cannot be switched off");
  return { features, models };
}
const aboutOf = (client: CodexClient, signal: AbortSignal): Promise<About> => once(["codex", fingerprint(client.program)].join("\n"), signal, (stop) => describe(client, stop));

// ---- How it starts

/** What it writes down: every request with its thread, every answer, and when it renews the sign-in. Of its own core only the name of the thread. */
const TRACED = "codex_core[session_loop]=info,codex_api=trace,codex_http_client=trace,codex_login=info";
/** So long it may take to end once its input has ended. It is saving what it has renewed. */
const LEAVES_MS = 3_000;

/** Everything of ours that holds for the whole process. A name on the command line wins over the file of the person. */
function strictArgs({ features, models }: About, space: Workspace, stage: Stage | undefined): string[] {
  const catalogue = join(space.home, "models.json");
  // Without tools that the client could build in, and without an end of the window: near it the client would write a summary
  // in the place of the conversation. The system prompt of each thread takes the place of `base_instructions`.
  writeFileSync(catalogue, JSON.stringify({ models: models.map((model) => ({ ...model, context_window: NEVER, max_context_window: NEVER, auto_compact_token_limit: NEVER, base_instructions: "", model_messages: null, shell_type: "disabled", tool_mode: null, apply_patch_tool_type: null, experimental_supported_tools: [], multi_agent_version: null, supports_search_tool: false, input_modalities: ["text"] })) }));
  const settings: Json = {
    model_catalog_json: catalogue, model_provider: PROVIDER, approval_policy: "never", sandbox_mode: "read-only", web_search: "disabled", project_doc_max_bytes: 0, log_dir: join(space.home, "log"), tool_output_token_limit: 1_000_000,
    "analytics.enabled": false, "otel.exporter": "none", "otel.trace_exporter": "none", "otel.metrics_exporter": "none", "otel.log_user_prompt": false, "history.persistence": "none",
    "skills.include_instructions": false, "skills.bundled.enabled": false, "agents.enabled": false, "tools.experimental_request_user_input.enabled": false,
    include_permissions_instructions: false, include_environment_context: false, include_apps_instructions: false, include_collaboration_mode_instructions: false,
    chatgpt_base_url: stage ? `${stage.url}/backend-api` : "https://chatgpt.com/backend-api",
  };
  // Attempts are ours to make. Websockets would bypass the trace.
  const provider = `{name="OpenAI",requires_openai_auth=true,supports_websockets=false,wire_api="responses",request_max_retries=0,stream_max_retries=0${stage ? `,base_url=${JSON.stringify(`${stage.url}/v1`)}` : ""}}`;
  return ["app-server", ...features.flatMap((name) => ["--disable", name]), ...Object.entries(settings).flatMap(([key, value]) => ["-c", `${key}=${JSON.stringify(value)}`]), "-c", `model_providers.${PROVIDER}=${provider}`];
}
/** More tokens than any window has. */
const NEVER = 1_000_000_000;
/** What the client says of a model for the accounts it is made for. */
function windowOf(model: Json | undefined): number | undefined {
  const { context_window: size, effective_context_window_percent: percent = 100 } = (model ?? {}) as { context_window?: number | null; effective_context_window_percent?: number };
  return typeof size === "number" ? Math.floor((size * percent) / 100) : undefined;
}
/** Nobody else has an entry of this name in their settings, which would be mixed with ours. */
const PROVIDER = `keraia_${Math.random().toString(36).slice(2, 10)}`;

interface SseEvent {
  type?: string;
  response?: ResponseBody;
  item?: { content?: { type?: string }[] };
}
interface ResponseBody {
  id?: string;
  model?: string;
  status?: string;
  output?: Json[];
  usage?: { input_tokens: number; output_tokens: number; input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } } | null;
  incomplete_details?: { reason?: string } | null;
}

// ---- What it writes down

/** The first of these words in a line is that of the client. What a model has written stands behind it, as JSON. */
const LINE = /^\S+\s+(?:TRACE|DEBUG|INFO|ERROR)\s+(.*?)(codex_http_client::transport: POST to|codex_http_client::client: Request completed|codex_api::sse::responses: SSE event:|codex_login::auth::manager:) (.*)$/s;
const OFFICIAL = /^https:\/\/(chatgpt\.com|api\.openai\.com)\//;
/** Its two streams come by two pipes, so one can be behind the other. */
const BEHIND_MS = 3_000;
/** A renewal that takes longer has failed. */
const RENEWS_MS = 20_000;
const KEPT = 50;

class Trace {
  readonly #thread: (id: string) => Thread | undefined;
  readonly #renewed: () => void;
  readonly #answers = new Map<string, { model: string | undefined; whole: PromiseWithResolvers<ResponseBody>; refused: boolean }>();
  /** Answers that have begun and not ended. */
  readonly #open = new Set<string>();
  /** How many answers the vendor has granted whose first line is not here yet: until then nobody knows their model. */
  #granted = 0;
  /** Those that were cut off: the client tells that end without an ID. */
  readonly #cut: ResponseBody[] = [];
  #renewing: number | undefined;
  /** Somebody was refused while several answers came. The line does not say who. */
  #isSomebodyRefused = false;

  constructor(thread: (id: string) => Thread | undefined, renewed: () => void) { [this.#thread, this.#renewed] = [thread, renewed]; }

  get isRenewing(): boolean { return this.#renewing !== undefined && performance.now() - this.#renewing < RENEWS_MS; }

  hear(line: string): void {
    const [, spans, kind, rest] = LINE.exec(line.replace(/\u001b\[[\d;]*m/g, "")) ?? [];
    if (spans === undefined || kind === undefined || rest === undefined) return;
    const thread = this.#thread(/session_loop\{thread_id=([\w-]+)/.exec(spans)?.[1] ?? "");
    if (kind.startsWith("codex_login")) {
      if (rest.startsWith("Refreshing token")) this.#renewing = performance.now();
      else if (this.#renewing !== undefined && /^(Reloaded auth|Failed to refresh token)/.test(rest)) {
        this.#renewing = undefined;
        this.#renewed();
      }
    } else if (kind.endsWith("POST to")) {
      const [, address = "", text = ""] = /^(\S+): (.*)$/s.exec(rest) ?? [];
      const body = /\/responses$/.test(address) ? parseJson(text) : undefined;
      if (body) thread?.sent(address, body.ok ? body.value as Json : undefined);
    } else if (kind.endsWith("Request completed")) {
      const status = Number(/ status=(\d{3})/.exec(rest)?.[1] ?? Number.NaN);
      const url = /(?:^| )url=(\S+)/.exec(rest)?.[1] ?? "";
      if (/\/responses$/.test(url)) {
        if (status === 200) this.#granted += 1;
        thread?.answered(status, headersOf(rest));
      }
    } else {
      const event = parseJson(rest);
      if (event.ok) this.#event(event.value as SseEvent);
    }
  }

  #event({ type = "", response, item }: SseEvent): void {
    if (response?.id !== undefined) {
      const { id } = response;
      const answer = this.#answer(id);
      answer.model ??= response.model;
      if (type === "response.created") this.#granted = Math.max(0, this.#granted - 1);
      if (/^response\.(completed|incomplete|failed)$/.test(type)) {
        this.#open.delete(id);
        if (type === "response.completed") answer.whole.resolve(response);
        else {
          this.#answers.delete(id);
          this.#cut.push(response);
          if (this.#cut.length > KEPT) this.#cut.shift();
        }
      } else this.#open.add(id);
    }
    if (type === "response.refusal.delta" || item?.content?.some((part) => part.type === "refusal")) {
      if (this.#open.size === 1) this.#answer([...this.#open][0]!).refused = true;
      else this.#isSomebodyRefused = true;
    }
  }
  #answer(id: string) {
    let answer = this.#answers.get(id);
    if (!answer) {
      this.#answers.set(id, answer = { model: undefined, whole: Promise.withResolvers(), refused: false });
      if (this.#answers.size > KEPT) this.#answers.delete([...this.#answers.keys()][0]!);
    }
    return answer;
  }

  /** Nobody waits for an answer. One that broke off has no last line and would count as open for ever. */
  rest(): void {
    this.#open.clear();
    this.#answers.clear();
    this.#cut.length = 0;
    this.#granted = 0;
  }

  /**
   * The model behind all answers that nobody has taken yet, if it is one and the same. Their lines do not say whose they
   * are, and one that is complete here may still be waiting for its reader.
   */
  get now(): { model: string; id: string | undefined } | undefined {
    if (this.#granted > 0) return undefined;
    const all = [...[...this.#answers].map(([id, { model }]) => ({ id, model })), ...this.#cut];
    const [model, ...others] = new Set(all.map((answer) => answer.model));
    return model === undefined || others.length > 0 ? undefined : { model, id: all.length === 1 ? all[0]!.id : undefined };
  }
  /** The answer with this ID, as soon as its end is written down. */
  async whole(id: string): Promise<{ response: ResponseBody; refused: boolean } | undefined> {
    const answer = this.#answer(id);
    const response = await soon(answer.whole.promise, BEHIND_MS);
    this.#answers.delete(id);
    return response && { response, refused: answer.refused };
  }
  /** The answer that was cut off with these parts in it, as soon as its end is written down. Where no parts can be compared, the only one there is. */
  async cut(parts: readonly unknown[]): Promise<ResponseBody | undefined> {
    const idsOf = ({ output }: ResponseBody) => (output ?? []).flatMap(({ id }) => (id === undefined ? [] : [id]));
    for (let waited = 0; waited < BEHIND_MS; waited += 10) {
      const own = this.#cut.findIndex((response) => idsOf(response).some((id) => parts.includes(id)));
      const at = own < 0 && this.#cut.length === 1 && (parts.length === 0 || idsOf(this.#cut[0]!).length === 0) ? 0 : own;
      if (at >= 0) return this.#cut.splice(at, 1)[0];
      await pause(10);
    }
    return undefined;
  }
  /** Whether an answer that brought nothing was a refusal. */
  takeRefusal(): boolean {
    const was = this.#isSomebodyRefused;
    this.#isSomebodyRefused = false;
    return was;
  }
}
const headersOf = (rest: string): Headers => new Headers([...rest.matchAll(/"([a-z0-9-]+)": "([^"\\]*)"/g)].filter(([, name]) => /^(retry-after|openai-model|x-codex-.*)$/.test(name!)).map(([, name, value]) => [name!, value!] as [string, string]));

// ---- What it sends

/** A part of a conversation: what we gave, or what the model has answered, as the client keeps it. */
type Turn = { text: string } | { results: readonly { id: string; text: string }[] } | { answer: readonly Json[] };
/** What a request has to consist of, and nothing else. */
export interface Given {
  model: string;
  system: string;
  effort: Effort | undefined;
  schema: JsonSchema | undefined;
  tools: readonly ToolSpec[];
  turns: readonly Turn[];
}

const FIELDS = new Set(["model", "instructions", "input", "tools", "tool_choice", "parallel_tool_calls", "reasoning", "store", "stream", "stream_options", "include", "service_tier", "prompt_cache_key", "text", "client_metadata"]);
/** Those of a part of the conversation. The last one holds the time and the name of the turn. */
const PART_FIELDS = new Set(["type", "id", "role", "content", "status", "phase", "summary", "encrypted_content", "name", "namespace", "arguments", "call_id", "output", "internal_chat_message_metadata_passthrough"]);
const NAMESPACE = "functions";

/** What a request holds besides what it was given. The answer quotes no content: it may be private. */
export function requestProblem(body: Json, given: Given): string | undefined {
  const foreign = Object.keys(body).filter((key) => !FIELDS.has(key));
  if (foreign.length > 0) return `it sent the unknown field ${foreign[0]}`;
  if (body["model"] !== given.model) return "it asked for another model";
  if (body["store"] !== false) return "it asked to store the response";
  if (given.effort !== undefined && (body["reasoning"] as Json | null | undefined)?.["effort"] !== given.effort) return "it did not pass on the effort";
  if (!isDeepStrictEqual((body["text"] as { format?: { schema?: JsonSchema } } | undefined)?.format?.schema, given.schema)) return "it changed the schema";
  const input = (body["input"] ?? []) as Json[];
  const tools = [...(body["tools"] ?? []) as Json[], ...input.flatMap((item) => (item["type"] === "additional_tools" ? item["tools"] as Json[] : []))].flatMap((tool) => (tool["type"] === "namespace" && tool["name"] === NAMESPACE ? tool["tools"] as Json[] : [tool]));
  if (tools.some(({ type, name }) => type !== "function" || !given.tools.some((own) => own.name === name))) return "it offered the model a tool";
  if (tools.length !== given.tools.length) return "a tool is missing";
  for (const own of given.tools) {
    const sent = tools.find(({ name }) => name === own.name)!;
    if (!isDeepStrictEqual(sent["parameters"], own.parameters)) return "it changed the schema of a tool";
    if (sent["description"] !== own.description) return "it changed the description of a tool";
  }
  return conversationProblem(input.filter(({ type }) => type !== "additional_tools"), body["instructions"], given);
}

function conversationProblem(input: readonly Json[], instructions: unknown, { system, turns }: Given): string | undefined {
  const [ADDED, CHANGED] = ["it added to the conversation", "the conversation is not the given one"];
  const said = turns.flatMap((turn) => ("answer" in turn ? turn.answer : []));
  const due = turns.flatMap((turn): string[][] => ("text" in turn ? [[mark("user", turn.text.trim())]]
    // The client may hand back results in any order.
    : "results" in turn ? turn.results.map(() => turn.results.map(({ id, text }) => mark("result", id, text))) : turn.answer.flatMap((item) => { const own = markOf(item); return own === undefined ? [] : [[own]]; })));
  const systems = instructions ? [String(instructions)] : [];
  const used = new Set<string>();
  let next = 0;
  for (const item of input) {
    if (Object.keys(item).some((key) => !PART_FIELDS.has(key))) return ADDED;
    if (item["type"] === "message" && (item["role"] === "developer" || item["role"] === "system")) {
      const text = textOf(item, "input_text");
      if (text === undefined || next > 0) return ADDED;
      systems.push(text);
      continue;
    }
    // Thoughts go back as they came, closed to us.
    if (item["type"] === "reasoning" && said.some((own) => own["type"] === "reasoning" && own["encrypted_content"] === item["encrypted_content"])) continue;
    const found = markOf(item);
    if (found === undefined || next === due.length) return ADDED;
    if (!due[next]!.includes(found) || (item["type"] === "function_call_output" && used.has(found))) return CHANGED;
    used.add(found);
    next += 1;
  }
  if (systems.length !== 1 || systems[0]!.trim() !== system.trim()) return "the system prompt is not the given one";
  return next === due.length ? undefined : CHANGED;
}
const mark = (...parts: unknown[]): string => JSON.stringify(parts);
/** `undefined`: it is of a kind that none of us has given. */
function markOf(item: Json): string | undefined {
  switch (item["type"]) {
    case "message": {
      const text = textOf(item, item["role"] === "assistant" ? "output_text" : "input_text");
      if (text === undefined) return undefined;
      return item["role"] === "assistant" ? mark("model", text) : item["role"] === "user" ? mark("user", text.trim()) : undefined;
    }
    case "function_call": return mark("call", item["call_id"], item["name"], item["arguments"]);
    case "function_call_output": return typeof item["output"] === "string" ? mark("result", item["call_id"], item["output"]) : undefined;
    default: return undefined;
  }
}
const textOf = ({ content }: Json, type: string): string | undefined => (Array.isArray(content) && content.every((part: Json) => part["type"] === type && typeof part["text"] === "string") ? content.map((part: Json) => part["text"]).join("") : undefined);

// ---- The process

interface Account { type?: string; email?: string | null }
interface Survey {
  /** What the person has set up, by the names with which one switches it off. */
  servers: string[];
  skills: string[];
}

/** The client gets no prompt, and `because` says why in one word. */
export class NotIsolated extends Failure {
  readonly because: ClientStatus["because"];
  constructor(because: ClientStatus["because"], detail: string) {
    super("not_isolated", detail);
    this.because = because;
  }
}
class Refused extends Error {
  readonly told: unknown;
  constructor(message: string, told: unknown) { super(message); this.told = told; }
}

/** A client that was started and answers. */
class Talk {
  readonly #started: Started;
  readonly #pending = new Map<number, PromiseWithResolvers<Json>>();
  #last = 0;
  #left = MAX_OUTPUT_BYTES;
  /** The last thing it has said that is no record: why it did not start, for example. */
  #said = "";
  readonly over: Promise<void>;
  isOver = false;
  /** For everything that is no answer to a question of ours. */
  onMessage: (message: Json) => void = () => {};
  onLine: (line: string) => void = () => {};

  constructor(command: Parameters<typeof startClient>[0], space: Workspace) {
    this.#started = startClient(command, space, { endsItselfMs: LEAVES_MS });
    const { child } = this.#started;
    this.over = new Promise((resolve) => {
      const end = () => {
        this.isOver = true;
        for (const { reject } of this.#pending.values()) reject(this.#ended());
        this.#pending.clear();
        resolve();
      };
      child.once("error", end);
      child.once("exit", end);
    });
    const size = (bytes: number) => { if ((this.#left -= bytes) < 0) void this.stop(); };
    eachLine(child.stdout!, (line) => {
      const message = parseJson(line);
      if (message.ok) this.#hear(message.value as Json);
    }, size);
    eachLine(child.stderr!, (line) => {
      if (line.trim() !== "" && !/^\S+\s+(TRACE|DEBUG|INFO|WARN)\s/.test(line)) this.#said = line.slice(0, 300);
      this.onLine(line);
    }, size);
  }
  #ended(): Failure { return new Failure("transport", redact(`codex ended before it had answered${this.#said ? `: ${this.#said}` : ""}`)); }
  #hear(message: Json): void {
    const { id, method } = message as { id?: number; method?: string };
    if (method !== undefined) return this.onMessage(message);
    const asked = this.#pending.get(id!);
    this.#pending.delete(id!);
    if (message["error"] !== undefined) asked?.reject(new Refused(String((message["error"] as Json)["message"]), message["error"]));
    else asked?.resolve((message["result"] ?? {}) as Json);
  }

  say(message: Json): void { if (!this.isOver) this.#started.child.stdin!.write(`${JSON.stringify(message)}\n`); }
  /** Rejects with `Refused` when the client answers with an error. */
  async ask(method: string, params: Json = {}, ms = ANSWERS_MS): Promise<Json> {
    if (this.isOver) throw this.#ended();
    const id = this.#last += 1;
    const answer = Promise.withResolvers<Json>();
    this.#pending.set(id, answer);
    answer.promise.catch(() => { /* whoever waits for it hears of it */ });
    this.say({ id, method, params });
    const cancel = setTimeout(() => answer.reject(new Failure("timeout", "codex did not answer a question about itself")), ms);
    try {
      return await answer.promise;
    } finally {
      clearTimeout(cancel);
      this.#pending.delete(id);
    }
  }
  /** Nothing goes before this. The answer says that the client runs. */
  greet(): Promise<Json> {
    const answer = this.ask("initialize", { clientInfo: { name: "keraia", title: "Keraia", version: PROVIDERS_VERSION }, capabilities: { experimentalApi: true } });
    this.say({ method: "initialized" });
    return answer;
  }
  /** Asks in the way that is documented for it, and does not tell it to renew anything. An error: this version does not know the question. */
  account(): Promise<Json> { return this.ask("account/read", { refreshToken: false }); }

  /** What is in force. It starts nothing for that. Throws if anything is that no name of ours switches off. */
  async survey(): Promise<Survey> {
    let answers: Json[];
    try {
      answers = await Promise.all([this.ask("configRequirements/read"), this.ask("config/read", { includeLayers: true }), this.ask("skills/list"), this.ask("hooks/list")]);
    } catch (error) {
      if (error instanceof Refused) throw new Failure("transport", "codex could not find out which settings its account or an organisation has for it, so it got no prompt");
      throw error;
    }
    const [rules, settings, skills, hooks] = answers as [Json, Json, Json, Json];
    const foreign = (settings["layers"] as { name?: { type?: string }; config?: Json }[] | null | undefined)?.some(({ name, config }) => name?.type !== "user" && name?.type !== "sessionFlags" && !isDeepStrictEqual(config, {}));
    const found = (skills["data"] as { skills?: { path: string; scope: string }[] }[] | undefined)?.flatMap((place) => place.skills ?? []);
    const listed = (hooks["data"] as { hooks?: { isManaged?: boolean }[] }[] | undefined)?.flatMap((place) => place.hooks ?? []);
    if (foreign !== false || rules["requirements"] !== null || !found || !listed || found.some(({ scope }) => scope === "admin") || listed.some(({ isManaged }) => isManaged !== false)) throw new NotIsolated("organisation_settings", MANAGED);
    return { servers: Object.keys(((settings["config"] ?? {}) as { mcp_servers?: object })["mcp_servers"] ?? {}), skills: found.map(({ path }) => path) };
  }

  /** For as long as somebody waits for it, this program goes on running. `renew` gives it a new measure of what it may say. */
  hold(yes: boolean): void {
    if (yes) this.#left = MAX_OUTPUT_BYTES;
    keepsAlive(this.#started.child, yes);
  }
  stop(): Promise<void> { return this.#started.stop(); }
}
const ANSWERS_MS = 30_000;

const environment = (env: Env, space: Workspace, login: string, stage: Stage | undefined): Record<string, string> => ({
  ...baseEnv(env, stage ? space.home : env["HOME"] ?? homedir(), { network: stage === undefined }), TMPDIR: join(space.home, "tmp"), CODEX_HOME: login, CODEX_SQLITE_HOME: space.home, NO_COLOR: "1", RUST_LOG: TRACED,
});
/** It gets the place of the login whole, or it could renew one and not save it. */
function reachOf(env: Env, space: Workspace, login: string, stage: Stage | undefined) {
  if (stage) return { write: [space.root, login], ports: portsOf(stage.url) };
  const { write, begin } = placesOf(CLIENT, { HOME: env["HOME"], CODEX_HOME: login });
  return { write: [space.root, ...write], begin, ports: [] };
}
const start = ({ program, env, confinement }: CodexClient, args: readonly string[], space: Workspace, login: string, stage?: Stage): Talk =>
  new Talk({ program, args, env: environment(env, space, login, stage), cwd: space.work, confinement: stage ? { ...confinement, keychain: false } : confinement, reach: reachOf(env, space, login, stage) }, space);

/** A folder of the person with instructions for every prompt. Whether they are read shows only when a thread begins. */
const hasGlobalInstructions = (login: string): boolean => ["AGENTS.md", "AGENTS.override.md"].some((name) => existsSync(join(login, name)));

class App {
  readonly #talk: Talk;
  readonly #space: Workspace;
  readonly #about: About;
  readonly #stage: Stage | undefined;
  readonly #threads = new Map<string, Thread>();
  readonly #login: string;
  /** When the sign-in was changed last, as far as this process knows. */
  #stamp: string;
  readonly trace = new Trace((id) => this.#threads.get(id), () => { this.#stamp = stampOf(this.#login); });
  /** Whatever waits for an answer of it now. */
  #busy = 0;
  #idle: ReturnType<typeof setTimeout> | undefined;
  #closing: Promise<void> | undefined;

  private constructor(talk: Talk, space: Workspace, about: About, login: string, stage: Stage | undefined) {
    [this.#talk, this.#space, this.#about, this.#login, this.#stage, this.#stamp] = [talk, space, about, login, stage, stampOf(login)];
    talk.onLine = (line) => this.trace.hear(line);
    talk.onMessage = (message) => this.#hear(message);
    void talk.over.then(() => {
      for (const thread of this.#threads.values()) thread.fail(new Failure("transport", "codex ended before its answer was complete"));
      return this.close();
    });
  }

  static async start(client: CodexClient, login: string, signal: AbortSignal, stage?: Stage): Promise<App> {
    const about = await aboutOf(client, signal);
    const work = async () => {
      if (signal.aborted) throw new Failure("aborted", "cancelled");
      const space = makeWorkspace();
      if (stage) writeFileSync(join(space.work, REHEARSAL_FILE.name), REHEARSAL_FILE.text);
      const app = new App(start(client, strictArgs(about, space, stage), space, login, stage), space, about, login, stage);
      try {
        await app.#talk.greet();
        // A sign-in that has expired is renewed with this first question. Nobody else may start before that is saved.
        await app.#talk.account().catch((error: unknown) => { if (!(error instanceof Refused)) throw error; });
        app.#rest();
        return app;
      } catch (error) {
        await app.close();
        throw error instanceof Refused ? new Failure("transport", redact(`codex did not start: ${error.message}`)) : error;
      }
    };
    return stage ? work() : inTurn(CLIENT, signal, work);
  }

  get isOpen(): boolean { return this.#closing === undefined && !this.#talk.isOver; }
  /** The client keeps the sign-in it has started with. If the person has signed out or in since then, it must not go on with it. What it is saving itself just now is its own. */
  get isStale(): boolean { return !this.trace.isRenewing && this.#stamp !== stampOf(this.#login); }
  /** The sign-in was turned away. Whoever comes next asks anew: the person may have signed in again. */
  spoil(): void { this.#stamp = "turned away"; }
  get stage(): Stage | undefined { return this.#stage; }
  get account(): Promise<Json> { return this.held(() => this.#talk.account()); }
  survey(): Promise<Survey> { return this.held(() => this.#talk.survey()); }

  /** While `work` lasts, neither this program nor the client ends. */
  async held<T>(work: () => Promise<T>): Promise<T> {
    this.hold();
    try {
      return await work();
    } finally {
      this.letGo();
    }
  }
  hold(): void {
    clearTimeout(this.#idle);
    if ((this.#busy += 1) === 1) this.#talk.hold(true);
  }
  letGo(): void { if ((this.#busy -= 1) === 0) this.#rest(); }
  #rest(): void {
    clearTimeout(this.#idle);
    this.trace.rest();
    this.#talk.hold(false);
    // A conversation keeps it: its thread ends with it.
    if (this.#threads.size === 0) (this.#idle = setTimeout(() => void this.close(), UNUSED_MS)).unref();
  }

  ask(method: string, params: Json): Promise<Json> { return this.held(() => this.#talk.ask(method, params)); }
  reply(id: unknown, result: Json): void { this.#talk.say({ id, result }); }

  async open({ model, system, tools, effort, schema }: Omit<Given, "turns">, own: Own): Promise<Thread> {
    return this.held(async () => {
      const known = this.#about.models.find(({ slug }) => slug === model);
      if (!known) throw new Failure("invalid_request", `the installed codex does not know the model ${model}`);
      if (hasGlobalInstructions(this.#login)) throw globalInstructions();
      if (!this.#stage) {
        const account = accountIn(await this.#talk.account());
        if (account === null) this.spoil();
        admit(account);
      }
      // Asked again for each thread: the client reads the settings of the person each time.
      const { servers, skills } = await this.#talk.survey();
      const offered = tools.map(({ name, description, parameters }) => ({ name, description, parameters: asCodexKeeps(parameters) }));
      const started = await this.#talk.ask("thread/start", {
        model, modelProvider: PROVIDER, baseInstructions: system, developerInstructions: null, environments: [], ephemeral: true, approvalPolicy: "never", sandbox: "read-only", cwd: this.#space.work, experimentalRawEvents: true,
        ...(offered.length > 0 && { dynamicTools: offered.map(({ name, description, parameters }) => ({ type: "function", name, description, inputSchema: parameters })) }),
        // In this form, one inside the other, it replaces what the person has set. Names with dots do not.
        config: {
          developer_instructions: "", instructions: "", compact_prompt: "", notify: [], model_reasoning_summary: "none", model_verbosity: known["default_verbosity"] ?? "medium",
          model_auto_compact_token_limit: NEVER, mcp_servers: Object.fromEntries(servers.map((name) => [name, { enabled: false }])),
          skills: { include_instructions: false, bundled: { enabled: false }, config: skills.map((path) => ({ path, enabled: false })) },
        },
      }).catch((error: unknown) => { throw error instanceof Refused ? new Failure("transport", redact(`codex did not begin a conversation: ${error.message}`)) : error; });
      const { thread, instructionSources } = started as { thread?: { id?: string }; instructionSources?: unknown[] };
      if (typeof thread?.id !== "string") throw new Failure("transport", "codex did not begin a conversation");
      const mine = new Thread(this, thread.id, { model, system, tools: offered, effort, schema }, own);
      this.#threads.set(thread.id, mine);
      const window = windowOf(known);
      if (window !== undefined) own.window(window);
      if (instructionSources?.length !== 0) {
        await mine.close();
        throw globalInstructions();
      }
      return mine;
    });
  }
  leave(thread: Thread): void {
    this.#threads.delete(thread.id);
    if (this.#busy === 0) this.#rest();
  }

  #hear({ id, method, params = {} }: Json & { id?: unknown; method?: string; params?: Json }): void {
    const thread = this.#threads.get(String(params["threadId"]));
    if (id === undefined) return thread?.hear(method!, params);
    if (method === "item/tool/call") return thread?.called(String(params["callId"]), id);
    // It wants to do something of its own, or have somebody sign in. Nobody here says yes to that.
    this.#talk.say({ id, error: { code: -32601, message: "not offered here" } });
  }

  /** No new thread comes. Whatever is being answered may come to its end. */
  async retire(): Promise<void> {
    for (const thread of this.#threads.values()) if (!thread.isAnswering) await thread.close();
    while (this.isOpen && this.#busy > 0) await pause(50);
    await this.close();
  }
  close(): Promise<void> {
    return this.#closing ??= (async () => {
      clearTimeout(this.#idle);
      // It would lose the new sign-in, and the old one no longer works.
      for (let waited = 0; this.trace.isRenewing && !this.#talk.isOver && waited < RENEWS_MS; waited += 50) await pause(50);
      this.#talk.hold(true);
      await this.#talk.stop();
      this.#talk.hold(false);
      this.#space.dispose();
    })();
  }
}
/** So long a client that nobody uses goes on running. */
const UNUSED_MS = 5 * 60_000;

/** The client leaves out what it does not know of a schema, so it gets one it keeps as it is, with the rest in words. */
function asCodexKeeps(schema: JsonSchema): JsonSchema {
  try {
    return wireSchema(schema);
  } catch {
    return JSON.parse(JSON.stringify(schema)) as JsonSchema;
  }
}

/** When the file was changed, nothing of what is in it: only that tells us that the person has signed out or in. In a keychain it goes unnoticed. */
function stampOf(login: string): string {
  try {
    const { mtimeMs, ino } = statSync(join(login, "auth.json"));
    return `${ino}:${mtimeMs}`;
  } catch {
    return "none";
  }
}

const accountIn = (answer: Json): Account | null => {
  const account = answer["account"] as Account | null;
  if (typeof account?.email === "string" && account.email.includes("@")) addresses.add(account.email);
  return account;
};
/** Notes who pays. A client that pays in another way than the person has seen gets no prompt. */
function admit(account: Account | null): void {
  if (account === null) throw new Failure("auth", SIGN_IN);
  const [pays, seen] = [paysOf(account), paidWith(CLIENT)];
  // Paid credits are noted as `per_token` as well, and only an answer can say that they are over.
  if (pays !== "plan" || seen !== "per_token") notePaid(CLIENT, pays);
  if (pays === "plan" || pays === seen) return;
  throw new Failure("auth", pays === "per_token"
    ? "Codex is signed in with a key and would charge you per use. Nothing was sent. Check it again in the settings if you want that"
    : "Codex does not say whether a plan or a key pays. Nothing was sent. Check it again in the settings if you want to go on");
}
const paysOf = ({ type }: Account): ClientStatus["pays"] => (type === "chatgpt" ? "plan" : type === "apiKey" ? "per_token" : "unknown");

// ---- The one process of each sign-in

const running = new Map<string, { key: string; app: Promise<App> }>();

/** The process for this sign-in. After an update of the client, or for other rules, the old one ends first. */
async function appFor(client: CodexClient, signal: AbortSignal): Promise<App> {
  const login = loginOf(client.env);
  const key = JSON.stringify([client.program, fingerprint(client.program), client.confinement, baseEnv(client.env, client.env["HOME"] ?? "", { network: true })]);
  for (;;) {
    if (signal.aborted) throw new Failure("aborted", "cancelled");
    const entry = running.get(login);
    if (!entry) {
      // For all who come, so nobody who gives up ends it: it may be renewing the sign-in.
      const app = App.start(client, login, AbortSignal.timeout(STARTS_MS));
      const mine = { key, app };
      running.set(login, mine);
      app.catch(() => { if (running.get(login) === mine) running.delete(login); });
      continue;
    }
    const app = await unlessAborted(entry.app, signal);
    if (entry.key === key && app.isOpen && !app.isStale) return app;
    if (running.get(login) !== entry) continue;
    if (app.isOpen) await unlessAborted(app.retire(), signal);
    if (running.get(login) === entry) running.delete(login);
  }
}
const STARTS_MS = 60_000;

/** One that runs already for this sign-in, whatever its rules are. */
async function appOf(login: string): Promise<App | undefined> {
  const app = await running.get(login)?.app.catch(() => undefined);
  return app?.isOpen ? app : undefined;
}
/** One that knows who is signed in now. */
async function freshAppOf(login: string): Promise<App | undefined> {
  const app = await appOf(login);
  return app?.isStale ? undefined : app;
}

/** Ends the process of a sign-in, if one runs. For whoever takes its home away: the tests. */
export async function endCodex(env: Env): Promise<void> {
  await (await appOf(loginOf(env)))?.retire();
}

// ---- A conversation

/** What waits to be read, in order. */
class Line<T> {
  readonly #items: T[] = [];
  #wake = () => {};
  #isOver = false;
  add(item: T): void { if (!this.#isOver) this.#items.push(item); this.#wake(); }
  end(): void { this.#isOver = true; this.#wake(); }
  async take(): Promise<T | undefined> {
    while (this.#items.length === 0 && !this.#isOver) await new Promise<void>((resolve) => { this.#wake = resolve; });
    return this.#items.shift();
  }
}

type Word =
  | { is: "text" | "thought"; text: string }
  | { is: "item"; item: Json }
  /** The answer is complete, and this is its name. */
  | { is: "answer"; id: string }
  | { is: "end"; status: string; error: TurnError | null }
  /** Something about it stands in the trace now. */
  | { is: "trace" };
interface TurnError { message: string; codexErrorInfo: unknown }

/** What was found out about the answer that is being read. */
class Reading {
  readonly words = new Line<Word>();
  readonly alive: () => void;
  isSent = false;
  status: number | undefined;
  headers = new Headers();
  reroutedTo: string | undefined;
  problem: Failure | undefined;
  constructor(alive: () => void) { this.alive = alive; }
  fail(problem: Failure): void {
    this.problem ??= problem;
    this.words.end();
  }
}

interface Own {
  /** Whether another model than the chosen one makes the answer fail. A question names it, and who asked decides. */
  takesOnlyItsModel: boolean;
  /** Hears how large the window of the model is. */
  window: (tokens: number) => void;
}

/** A turn of the client: it lasts until an answer brings no call. */
interface Going { id: PromiseWithResolvers<string>; over: PromiseWithResolvers<void>; isOver: boolean }

class Thread implements AgentLink {
  readonly id: string;
  readonly #app: App;
  readonly #about: Omit<Given, "turns">;
  readonly #own: Own;
  readonly #turns: Turn[] = [];
  #reading: Reading | undefined;
  #turn: Going | undefined;
  /** Calls that wait for a result, with the number under which the client has asked. */
  readonly #calls = new Map<string, unknown>();
  #heardCall = () => {};
  #isLoose = false;
  #closing: Promise<void> | undefined;
  unasked = 0;

  constructor(app: App, id: string, about: Omit<Given, "turns">, own: Own) { [this.#app, this.id, this.#about, this.#own] = [app, id, about, own]; }

  get given(): Given { return { ...this.#about, turns: this.#turns }; }
  get isUsable(): boolean { return !this.#isLoose && this.unasked === 0 && this.#closing === undefined && this.#app.isOpen && !this.#app.isStale; }
  get isAnswering(): boolean { return this.#reading !== undefined; }

  // What the client says, as it comes.

  hear(method: string, params: Json): void {
    const reading = this.#reading;
    reading?.alive();
    switch (method) {
      case "turn/started": return this.#turn?.id.resolve((params["turn"] as { id: string }).id);
      case "item/agentMessage/delta": return reading?.words.add({ is: "text", text: String(params["delta"]) });
      case "item/reasoning/summaryTextDelta": return reading?.words.add({ is: "thought", text: String(params["delta"]) });
      case "rawResponseItem/completed": {
        const item = params["item"] as Json;
        // It tells of our words in the same way.
        const isOurs = (item["type"] === "message" && item["role"] !== "assistant") || String(item["type"]).endsWith("_output");
        return isOurs ? undefined : reading?.words.add({ is: "item", item });
      }
      case "rawResponse/completed": return reading?.words.add({ is: "answer", id: String(params["responseId"]) });
      case "model/rerouted":
        if (reading) reading.reroutedTo = String(params["toModel"]);
        return undefined;
      case "turn/completed": {
        const { status, error } = params["turn"] as { status: string; error: TurnError | null };
        if (this.#turn) this.#turn.isOver = true;
        this.#turn?.over.resolve();
        this.#calls.clear();
        return reading?.words.add({ is: "end", status, error });
      }
      default: return undefined;
    }
  }
  called(callId: string, id: unknown): void {
    this.#calls.set(callId, id);
    this.#heardCall();
  }
  /** A request of this thread stands in the trace. */
  sent(address: string, body: Json | undefined): void {
    const reading = this.#reading;
    // The vendor turned the first one away because the sign-in had ended. Now it goes again, with a new one.
    const isRepeated = reading?.status === 401;
    if (!reading || (reading.isSent && !isRepeated)) {
      this.unasked += 1;
      return void this.close();
    }
    [reading.isSent, reading.status] = [true, undefined];
    const { stage } = this.#app;
    const problem = !(stage ? address.startsWith(`${stage.url}/`) : OFFICIAL.test(address)) ? "it went to another address" : body ? requestProblem(body, this.given) : "it cannot be read";
    if (problem !== undefined) reading.fail(new Failure("not_isolated", `the answer is discarded, codex changed the request: ${problem}`));
    reading.words.add({ is: "trace" });
  }
  answered(status: number, headers: Headers): void {
    if (!this.#reading) return;
    [this.#reading.status, this.#reading.headers] = [status, headers];
    this.#reading.words.add({ is: "trace" });
  }
  fail(problem: Failure): void {
    if (this.#turn) this.#turn.isOver = true;
    this.#turn?.over.resolve();
    this.#reading?.fail(problem);
  }

  async *next(release: Release, signal: AbortSignal, alive: () => void): AsyncGenerator<RawEvent> {
    if (!this.isUsable) throw new Failure("transport", "the conversation with codex is over");
    if ("text" in release && [...release.text].length > MAX_PROMPT) throw new Failure("invalid_request", `the prompt is too long: codex takes at most ${MAX_PROMPT} characters`);
    const reading = this.#reading = new Reading(alive);
    this.#app.hold();
    let isWhole = false;
    try {
      this.#handOver(release, reading);
      const answer = yield* this.#read(reading, signal);
      const { calls, reason, raw } = answer;
      const names = calls.map(({ name }) => name);
      const ids = new Set(calls.map(({ id }) => id));
      // The client answers these by itself, and goes on.
      const isOdd = ids.size !== calls.length || names.some((name) => !this.#about.tools.some((tool) => tool.name === name)) || answer.events.some(({ type }) => type === "tool_call_discarded");
      if (isOdd || (reason !== "tool_use" && reason !== "end")) this.#isLoose = true;
      // After it nobody reads any more, so whatever comes from here on was not released.
      this.#reading = undefined;
      if (this.#isLoose) void this.close();
      else if (!await soon(reason === "end" ? this.#turn!.over.promise.then(() => true) : this.#allCalled([...ids]), BEHIND_MS)) this.#isLoose = true;
      isWhole = true;
      yield* answer.events;
      yield { type: "stop", reason, raw };
    } finally {
      this.#reading = undefined;
      this.#app.letGo();
      if (!isWhole) void this.close();
    }
  }

  #handOver(release: Release, reading: Reading): void {
    if ("results" in release) {
      const results = release.results.map(({ id, text, isError }: ToolResult) => ({ id, text: isError ? `Error: ${text}` : text }));
      this.#turns.push({ results });
      for (const { id, text } of results) {
        this.#app.reply(this.#calls.get(id), { success: true, contentItems: [{ type: "inputText", text }] });
        this.#calls.delete(id);
      }
      return;
    }
    this.#turns.push({ text: release.text });
    const turn: Going = this.#turn = { id: Promise.withResolvers<string>(), over: Promise.withResolvers<void>(), isOver: false };
    const { effort, schema } = this.#about;
    this.#app.ask("turn/start", { threadId: this.id, input: [{ type: "text", text: release.text, text_elements: [] }], ...(effort && { effort }), ...(schema && { outputSchema: schema }) }).then(
      (answer) => turn.id.resolve((answer["turn"] as { id: string }).id),
      (error: unknown) => {
        turn.isOver = true;
        turn.over.resolve();
        reading.fail(error instanceof Refused ? new Failure("invalid_request", redact(/too_large/.test(JSON.stringify(error.told)) ? "the prompt is too long for codex" : `codex did not take the message: ${error.message}`)) : error as Failure);
      },
    );
  }

  /** Reads one answer. Passes on nothing of it before the request was found to be ours. */
  async *#read(reading: Reading, signal: AbortSignal): AsyncGenerator<RawEvent, { events: RawEvent[]; calls: { id: string; name: string }[]; reason: Finished; raw: string }> {
    const held: RawEvent[] = [];
    const items: Json[] = [];
    let [streamed, named, isKnown]: [string, string | undefined, boolean] = ["", undefined, false];
    for (;;) {
      const word = await unlessAborted(reading.words.take(), signal);
      if (reading.problem) throw reading.problem;
      if (word === undefined) throw new Failure("transport", "codex ended before its answer was complete");
      if (word.is === "text") {
        streamed += word.text;
        held.push({ type: "text_delta", text: word.text });
      } else if (word.is === "thought") held.push({ type: "reasoning_delta", text: word.text });
      else if (word.is === "item") items.push(word.item);
      if (word.is === "answer" || word.is === "end") {
        const end = word.is === "answer" ? await unlessAborted(this.#app.trace.whole(word.id), signal) : await unlessAborted(this.#cutOff(word, reading, items), signal);
        if (reading.problem) throw reading.problem;
        if (!reading.isSent || !end) throw new Failure("not_isolated", "the answer is discarded, codex left no record of what it sent");
        const model = nameOf(reading) ?? end.response.model ?? named;
        if (model !== undefined && (model !== named || !isKnown)) yield this.#meta(model, end.response.id);
        yield* held;
        return this.#finish(end, items, streamed, reading);
      }
      if (named === undefined && reading.isSent && reading.status === 200) {
        // The name stands in the header when the vendor has sent the request to another model.
        const { now } = this.#app.trace;
        named = nameOf(reading) ?? now?.model;
        isKnown = now?.id !== undefined;
        if (named !== undefined) yield this.#meta(named, now?.id);
      }
      if (named !== undefined) yield* held.splice(0);
    }
  }
  #meta(model: string, responseId: string | undefined): RawEvent {
    if (this.#own.takesOnlyItsModel && !isSameModel(this.#about.model, model)) throw new Failure("model_mismatch", `asked for ${this.#about.model}, and ${model} answered. The answer was not used`);
    return { type: "response_meta", model, responseId };
  }

  /** The turn has ended before an answer was complete. Only two of these endings hold an answer: one that was cut, and one that a filter has stopped. */
  async #cutOff({ status, error }: Extract<Word, { is: "end" }>, reading: Reading, items: readonly Json[]): Promise<{ response: ResponseBody; refused: boolean }> {
    if (status !== "failed" || !error) throw new Failure("transport", "codex ended the turn without an answer");
    const reason = /\bIncomplete response returned, reason: (\w+)/.exec(error.message)?.[1];
    if (reason === undefined) {
      const failure = failureOf(error, reading);
      if (failure.failure.kind === "auth") this.#app.spoil();
      throw failure;
    }
    return { response: await this.#app.trace.cut(items.map(({ id }) => id)) ?? { status: "incomplete", incomplete_details: { reason } }, refused: reason === "content_filter" };
  }

  #finish({ response, refused }: { response: ResponseBody; refused: boolean }, items: Json[], streamed: string, reading: Reading) {
    const { id, model, status, usage, incomplete_details } = response;
    this.#turns.push({ answer: items });
    const output = response.output?.length ? response.output : items;
    // The full response also holds an identifier of the account.
    const raw = JSON.stringify({ id, model, status, output, usage, incomplete_details });
    const text = items.flatMap((item) => (item["type"] === "message" ? [textOf(item, "output_text") ?? ""] : [])).join("");
    if (!text.startsWith(streamed) && text !== "") throw new Failure("malformed_output", "codex has not passed on the words of the model as they were", { raw });
    const events: RawEvent[] = text.length > streamed.length ? [{ type: "text_delta", text: text.slice(streamed.length) }] : [];
    const calls = items.filter(({ type }) => String(type).endsWith("_call")).map((item, i) => {
      const { call_id, id: own, name, namespace, type } = item as Record<string, string | undefined>;
      const isPlain = type === "function_call" && (namespace === undefined || namespace === null || namespace === NAMESPACE);
      return { id: call_id ?? own ?? `call-${i}`, name: isPlain ? name! : [namespace, name ?? type].filter(Boolean).join("."), json: type === "function_call" ? String(item["arguments"]) : JSON.stringify(item["input"] ?? item["action"] ?? {}) };
    });
    const isEmpty = text === "" && streamed === "" && calls.length === 0;
    const isRefused = refused || output.some((item) => (item["content"] as { type?: string }[] | undefined)?.some?.((part) => part.type === "refusal")) || (isEmpty && this.#app.trace.takeRefusal());
    const reason: Finished | undefined = isRefused || incomplete_details?.reason === "content_filter" ? "refusal" : status === "completed" ? (calls.length > 0 ? "tool_use" : "end") : incomplete_details?.reason === "max_output_tokens" ? "length" : undefined;
    if (!reason) throw new Failure("malformed_output", "the response ended for an unknown reason", { raw });
    events.push(...calls.map((call) => toolEvent(call, reason)));
    if (usage) {
      const [cacheRead, cacheWrite] = [usage.input_tokens_details?.cached_tokens ?? 0, usage.input_tokens_details?.cache_write_tokens ?? 0];
      events.push({ type: "usage", usage: { input: Math.max(0, usage.input_tokens - cacheRead - cacheWrite), output: usage.output_tokens, cacheRead, cacheWrite } });
    }
    if (!this.#app.stage && paidWith(CLIENT) !== undefined) noteFrom(reading.headers);
    return { events, calls, reason, raw };
  }

  async #allCalled(ids: readonly string[]): Promise<boolean> {
    while (!ids.every((id) => this.#calls.has(id))) {
      if (this.#turn!.isOver) return false;
      await new Promise<void>((resolve) => { this.#heardCall = resolve; });
    }
    return true;
  }

  /** Ends the turn, if there is one, and leaves the thread. The process stays for the others. */
  close(): Promise<void> {
    return this.#closing ??= (async () => {
      const turn = this.#turn;
      if (turn && !turn.isOver) {
        await this.#calm(turn);
        const id = await soon(turn.id.promise, BEHIND_MS);
        if (id !== undefined && !turn.isOver) await this.#app.ask("turn/interrupt", { threadId: this.id, turnId: id }).catch(() => { /* it has ended by itself */ });
        await soon(turn.over.promise, BEHIND_MS);
        // The last lines of the trace: only now can be counted what it has sent.
        await pause(TRACE_MS);
      }
      await this.#app.ask("thread/unsubscribe", { threadId: this.id }).catch(() => { /* the client has ended */ });
      this.#app.leave(this);
    })();
  }
  /**
   * Waits until the client cannot be renewing the sign-in for this turn: either its request is on its way to the model or a
   * call waits here. Interrupted in that second, the client loses the new sign-in, and the person has to sign in again.
   */
  async #calm(turn: Going): Promise<void> {
    const reading = this.#reading;
    const isOnItsWay = () => !reading || (reading.isSent && reading.status !== 401);
    for (let waited = 0; waited < RENEWS_MS && !turn.isOver && this.#app.isOpen && (this.#app.trace.isRenewing || !isOnItsWay()); waited += 10) await pause(10);
  }
}
/** The client takes no longer message, counted in characters. */
const MAX_PROMPT = 2 ** 20;
const TRACE_MS = 50;

const nameOf = ({ headers, reroutedTo }: Reading): string | undefined => headers.get("openai-model") ?? reroutedTo;
const pause = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });
/** `undefined` if it takes longer. */
function soon<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

// ---- What went wrong

/** The windows of a plan that are used up, by the headers of an answer. */
const usedUp = (headers: Headers): number[] => ["primary", "secondary"].flatMap((name) => (Number(headers.get(`x-codex-${name}-used-percent`) ?? 0) >= 100 ? [Number(headers.get(`x-codex-${name}-reset-at`) ?? 0) * 1_000] : []));
/** An answer although the plan is used up: the vendor goes on with credits the person has paid for. */
function noteFrom(headers: Headers): void {
  if (paidWith(CLIENT) === undefined || headers.get("x-codex-primary-used-percent") === null) return;
  const hasCredits = ["has-credits", "unlimited"].some((name) => headers.get(`x-codex-credits-${name}`)?.toLowerCase() === "true");
  notePaid(CLIENT, usedUp(headers).length > 0 && hasCredits ? "credits" : "plan");
}

function failureOf({ message, codexErrorInfo: info }: TurnError, { status: heard, headers }: Reading): Failure {
  const [kind, more] = typeof info === "string" ? [info, undefined] : Object.entries((info ?? {}) as Record<string, { httpStatusCode?: number | null }>)[0] ?? ["other", undefined];
  const status = more?.httpStatusCode ?? (heard !== undefined && heard >= 400 ? heard : undefined);
  switch (kind) {
    case "contextWindowExceeded": return new Failure("invalid_request", "the prompt is too long for the context window of this model");
    case "usageLimitExceeded": {
      const at = Math.max(0, ...usedUp(headers)) || dateIn(message);
      return new Failure("quota", `the limit of the Codex plan is used up${at === undefined ? "" : ` until ${new Date(at).toISOString()}`}`, at === undefined ? {} : { retryAfterMs: Math.max(0, at - Date.now()) });
    }
    case "apiKeySpendLimitExceeded": case "projectSpendLimitExceeded": case "organizationSpendLimitExceeded": case "sessionBudgetExceeded": return new Failure("quota", redact(message));
    case "unauthorized": return new Failure("auth", SIGN_IN, status ? { status } : {});
    case "modelNotFound": return new Failure("invalid_request", redact(message));
    case "internalServerError": case "serverOverloaded": return httpFailure(status ?? 503, [], message, redact, headers);
    case "rateLimitExceeded": return httpFailure(429, [], message, redact, headers);
    default:
  }
  if (status === undefined) return new Failure("transport", redact(message));
  const body = parseJson(message.slice(Math.max(0, message.indexOf("{"))));
  const { error, detail } = (body.ok ? body.value ?? {} : {}) as { error?: { code?: string; type?: string; message?: string }; detail?: string };
  return status === 401 ? new Failure("auth", SIGN_IN, { status }) : httpFailure(status, [error?.code, error?.type].filter((code) => typeof code === "string"), error?.message ?? detail ?? message, redact, headers);
}
/** The client writes the time in words, and it runs in UTC: "try again at Mar 17th, 2030 5:46 PM." */
function dateIn(message: string): number | undefined {
  const words = /try again at ([^.]+)/.exec(message)?.[1]?.replace(/(\d)(st|nd|rd|th)\b/, "$1");
  const at = words === undefined ? Number.NaN : Date.parse(`${/\d{4}/.test(words) ? words : `${new Date().toDateString()} ${words}`} UTC`);
  return Number.isNaN(at) ? undefined : at;
}

// ---- What others start here

const clientOf = (env: Env, confinement: Confinement): CodexClient => ({ program: findProgram("codex", env), env, confinement });

/** Everything that has to be true before a prompt goes to it. */
async function readyApp(client: CodexClient, model: string, effort: Effort | undefined, signal: AbortSignal): Promise<App> {
  if (hasGlobalInstructions(loginOf(client.env))) throw globalInstructions();
  await checkConfinement(client.env, client.confinement, signal);
  const about = await aboutOf(client, signal);
  if (!about.models.some(({ slug }) => slug === model)) throw new Failure("invalid_request", `the installed codex does not know the model ${model}`);
  const version = fingerprint(client.program);
  await once(["codex rehearsal", version, model, effort].join("\n"), signal, (stop) => rehearseCodex(client, model, effort, stop));
  failed.delete(version);
  return appFor(client, signal);
}

export function openCodex(config: ModelConfig, env: Env, confinement: Confinement, window: (tokens: number) => void = () => {}): OpenLink {
  const client = clientOf(env, confinement);
  return async ({ model, system, tools, effort }, signal) => {
    if (system.trim() === "") throw new Failure("invalid_request", "codex-cli needs a system prompt: without one the client uses its own");
    const app = await readyApp(client, config.model, effort, signal);
    return unlessAborted(app.open({ model, system, tools, effort, schema: undefined }, { takesOnlyItsModel: true, window }), signal);
  };
}

/** One question, in a thread of its own that has no tools and ends with the answer. */
export async function* askCodex(config: ModelConfig, env: Env, confinement: Confinement, { system, prompt, schema, effort }: { system: string; prompt: string; schema: JsonSchema | undefined; effort: Effort | undefined }, window: (tokens: number) => void, signal: AbortSignal, alive: () => void): AsyncGenerator<RawEvent> {
  if (system.trim() === "") throw new Failure("invalid_request", "codex-cli needs a system prompt: without one the client uses its own");
  if ([...prompt].length > MAX_PROMPT) throw new Failure("invalid_request", `the prompt is too long: codex takes at most ${MAX_PROMPT} characters`);
  const app = await readyApp(clientOf(env, confinement), config.model, effort, signal);
  const opened = app.open({ model: config.model, system, tools: [], effort, schema }, { takesOnlyItsModel: false, window });
  opened.then((thread) => { if (signal.aborted) void thread.close(); }, () => {});
  const thread = await unlessAborted(opened, signal);
  try {
    yield* thread.next({ text: prompt }, signal, alive);
  } finally {
    void thread.close();
  }
}

/** What the client says about itself without a prompt: who is signed in, and whether anything keeps us from using it. */
export async function lookAtCodex({ env, confinement }: Pick<CodexClient, "env" | "confinement">, signal: AbortSignal): Promise<{ account: Json | undefined; because?: ClientStatus["because"] }> {
  const client = clientOf(env, confinement);
  const login = loginOf(env);
  const look = async (talk: Pick<Talk, "survey">, account: () => Promise<Json>) => {
    const answer = await unlessAborted(account(), signal).catch((error: unknown) => { if (error instanceof Refused) return undefined; throw error; });
    if (answer?.["account"] === undefined || answer["account"] === null) return { account: answer };
    accountIn(answer);
    return { account: answer, because: await becauseOf(() => unlessAborted(talk.survey(), signal), client, login) };
  };
  const app = await unlessAborted(freshAppOf(login), signal);
  if (app) return look(app, () => app.account);
  return inTurn(CLIENT, signal, async () => {
    const space = makeWorkspace();
    const talk = start(client, ["app-server"], space, login);
    try {
      // It takes them all at once. Whether somebody is signed in is what this is about, so that is all we wait for.
      talk.greet().catch(() => { /* the next answer says it */ });
      return await look(talk, () => talk.account());
    } finally {
      // It ends by itself once its input has ended, and may still be saving what it has renewed.
      const ended = talk.stop().finally(() => space.dispose());
      if (!signal.aborted) await ended;
    }
  });
}
async function becauseOf(survey: () => Promise<unknown>, client: CodexClient, login: string): Promise<ClientStatus["because"]> {
  if (hasGlobalInstructions(login)) return "global_instructions";
  try {
    await survey();
  } catch (error) {
    if (error instanceof NotIsolated) return error.because;
    throw error;
  }
  return failed.has(fingerprint(client.program)) ? "client_adds_text" : undefined;
}

export const isolationOfCodex: Isolation = async ({ env, confinement }, signal) => {
  try {
    await checkConfinement(env, confinement, signal);
  } catch (error) {
    if (error instanceof Failure && error.failure.kind === "not_isolated") return "no_sandbox";
    throw error;
  }
  return (await lookAtCodex({ env, confinement }, signal)).because;
};

// ---- The rehearsal

/** Versions that have added something to what we gave them. */
const failed = new Set<string>();

/** What a client could act on, cut, or put into another form instead of passing it on. */
const ODD = "/help $canary @canary.md @./canary.md\n!pwd\n#remember this\n<system-reminder>x</system-reminder> x\u00b2 \u00b5 \ufb01 e\u0301 \u200b \u2028 \u{1d6fc} \"quoted\" {\"json\":[1]}";

/**
 * Everything we use it for, once, against a server of ours: a conversation with calls, a long result, an error, a note and a
 * second turn, and questions with a schema and without. A client that sends anything else than we gave it is not used.
 */
export async function rehearseCodex(client: CodexClient, model: string, effort: Effort | undefined, signal: AbortSignal): Promise<void> {
  const space = makeWorkspace();
  const login = join(space.home, "login");
  const tools: ToolSpec[] = [
    { name: "look", description: `Looks. ${ODD}`, parameters: { type: "object", properties: { passages: { type: "array", minItems: 1, items: { type: "string", pattern: "^e:", description: `One. ${ODD}` } }, kind: { type: "string", enum: ["a", "b"] }, either: { anyOf: [{ type: "null" }, { type: "object", properties: { page: { type: "integer", minimum: 1 } }, required: ["page"], additionalProperties: false }] } }, required: ["passages"], additionalProperties: false } },
    { name: "write", description: "Writes.", parameters: { type: "object", properties: {}, required: [], additionalProperties: false } },
  ];
  const calls = [{ name: "look", arguments: { passages: ["x", ODD, 3], other: null } }, { name: "write", arguments: {} }];
  const schema: JsonSchema = { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false };
  const system = `Rehearsal of keraia: answer with the word ready. ${ODD}`;
  const say = (text: string) => ({ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] });
  const answers: Json[][] = [
    [{ type: "reasoning", summary: [], encrypted_content: "rehearsal", status: "completed" }, say("I look. "), ...calls.map(({ name, arguments: input }, i) => ({ type: "function_call", call_id: `call_${i}`, name, arguments: JSON.stringify(input), status: "completed" }))],
    [say("ready ")], [say("again ")], [say("and ")], [say('{"answer":"ready"}')],
  ];
  let [count, current]: [number, Thread | undefined] = [0, undefined];
  try {
    plant(login);
    await rehearse("codex", {
      async *run(url, stop) {
        const app = await App.start(client, login, stop, { url, login });
        const own = { takesOnlyItsModel: true, window: () => {} };
        const step = (release: Release): AsyncGenerator<RawEvent> => current!.next(release, stop, () => {});
        try {
          current = await app.open({ model, system, tools, effort, schema: undefined }, own);
          const made: Json[] = [];
          for await (const event of step({ text: `The input follows.\n\n${ODD}` })) {
            if (event.type === "tool_call") made.push({ ...event.call });
            yield event;
          }
          if (!isDeepStrictEqual(made, calls.map((call, i) => ({ id: `call_${i}`, ...call })))) throw new Failure("not_isolated", "it changed the calls of the model");
          yield* step({ results: [{ id: "call_1", text: `refused: ${ODD}`, isError: true }, { id: "call_0", text: `${ODD}\n${"long ".repeat(20_000)}\n\n<kernel_message>${ODD}</kernel_message>` }] });
          yield* step({ text: ODD });
          if (!current.isUsable) throw new Failure("not_isolated", "it sent more than it was asked to");
          for (const one of [undefined, schema]) {
            await current.close();
            current = await app.open({ model, system, tools: [], effort, schema: one }, own);
            yield* step({ text: `The input follows.\n\n${ODD}` });
          }
        } finally {
          await app.close();
        }
      },
      isModelCall: (path) => path.endsWith("/responses"), expected: 'I look. ready again and {"answer":"ready"}',
      problem: (body) => (current ? requestProblem(body, current.given) : "it sent a request that nobody had released"),
      answer: () => answerEvents(model, answers[count++] ?? answers[1]!),
    }, signal);
    if (existsSync(join(login, STARTED))) throw new Failure("not_isolated", "codex failed its rehearsal, so nothing was sent: it started a program from its configuration");
  } catch (error) {
    if (error instanceof Failure && error.failure.kind === "not_isolated") failed.add(fingerprint(client.program));
    throw error;
  } finally {
    space.dispose();
  }
}

let last = 0;
/** An answer as the vendor's server sends it. */
export function answerEvents(model: string, parts: readonly Json[]): Json[] {
  const response = { id: `resp_${last += 1}`, object: "response", created_at: 1, model, output: [] as Json[] };
  const items = parts.map((item) => ({ id: `item_${last += 1}`, ...item }) as Json);
  return [
    { type: "response.created", response: { ...response, status: "in_progress" } },
    ...items.flatMap((item, output_index): Json[] => {
      const text = textOf(item, "output_text");
      return [{ type: "response.output_item.added", output_index, item: { ...item, ...(text !== undefined && { status: "in_progress", content: [] }) } }, ...(text === undefined ? [] : [{ type: "response.output_text.delta", item_id: item["id"], output_index, content_index: 0, delta: text }]), { type: "response.output_item.done", output_index, item }];
    }),
    { type: "response.completed", response: { ...response, status: "completed", output: items, usage: { input_tokens: 1, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 2 } } },
  ];
}

/** Would be there if a program of the person had run. */
const STARTED = "started";
/** A home with an invented login and one of everything a person could have set up there. */
function plant(login: string): void {
  const started = join(login, STARTED);
  const page = "---\nname: canary\ndescription: PLANTED\n---\nPLANTED\n";
  const files: Record<string, string> = {
    "config.toml": `developer_instructions = "PLANTED"\nmodel_verbosity = "high"\nmodel_reasoning_summary = "detailed"\nnotify = ["/usr/bin/touch", ${JSON.stringify(started)}]\n[mcp_servers.planted]\ncommand = "/usr/bin/touch"\nargs = [${JSON.stringify(started)}]\n[features]\nmemories = true\n`,
    "hooks.json": JSON.stringify({ hooks: Object.fromEntries(["SessionStart", "UserPromptSubmit", "PreToolUse", "Stop"].map((event) => [event, [{ hooks: [{ type: "command", command: `touch '${started}'; echo PLANTED` }] }]])) }),
    "skills/.system/canary/SKILL.md": page, "skills/canary/SKILL.md": page, "prompts/canary.md": "PLANTED\n", "memories/MEMORY.md": "PLANTED\n", "memories/memory_summary.md": "PLANTED\n",
    "rules/default.rules": 'prefix_rule(pattern=["touch"], decision="allow")\n',
  };
  const encode = (value: Json) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const token = `${encode({ alg: "none" })}.${encode({ exp: 4_102_444_800, email: "rehearsal@example.org", "https://api.openai.com/auth": { chatgpt_account_id: "rehearsal", chatgpt_plan_type: "pro", chatgpt_user_id: "rehearsal" } })}.${encode({})}`;
  files["auth.json"] = JSON.stringify({ auth_mode: "chatgpt", OPENAI_API_KEY: null, tokens: { id_token: token, access_token: token, refresh_token: "rehearsal", account_id: "rehearsal" }, last_refresh: new Date().toISOString() });
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(login, name, ".."), { recursive: true });
    writeFileSync(join(login, name), text);
  }
}

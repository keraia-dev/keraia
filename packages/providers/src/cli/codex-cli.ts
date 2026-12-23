// SPDX-License-Identifier: AGPL-3.0-only

// The installed Codex client in its non-interactive mode, for people with a ChatGPT subscription
// (spec 7.6). It works with the login in its own home directory, which this package never reads.
// Its JSON output does not name the model, so the answer is read from its trace, which also holds
// every request as it was sent.
//
// An organisation can send the client settings that no switch turns off: servers it starts, hooks
// that read the prompt, instructions. And no switch turns off its global instructions or skills,
// which `$name` in a prompt pulls in: LaTeX is full of `$name`. So before every prompt the client is
// asked which of these it has.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Failure, ProviderConfigError, httpFailure, redactor } from "../failure.ts";
import type { NativeRequest } from "../lower.ts";
import { parseJson } from "../schema.ts";
import { type RawEvent, type StreamOptions, defineProvider } from "../stream.ts";
import type { Finished, JsonSchema, ModelConfig, Provider } from "../types.ts";
import { PROVIDERS_VERSION } from "../version.ts";
import type { Confinement } from "./confine.ts";
import { checkConfinement } from "./probe.ts";
import { type Env, baseEnv, findProgram, fingerprint, makeWorkspace, runLines } from "./process.ts";
import { type Json, REHEARSAL_FILE, type Sent, once, portsOf, rehearsalAnswer, rehearsalRequest, rehearse, toSend } from "./rehearsal.ts";

const customized = () => new Failure("not_isolated", "codex would add its AGENTS.md or its skills to prompts. Log in once in a separate directory (`CODEX_HOME=<directory> codex login`) and set KERAIA_CODEX_HOME to it, or use an API key with the openai-chat provider");

/** The client takes no longer prompt, counted in characters. */
const MAX_PROMPT = 2 ** 20;

export function codexCli(config: ModelConfig, env: Env, { confinement = {}, ...options }: StreamOptions & { confinement?: Confinement } = {}): Provider {
  if (config.base_url !== undefined || config.api_key_env !== undefined) throw new ProviderConfigError("codex-cli uses the login of the installed client: leave base_url and api_key_env out", config.base_url === undefined ? "api_key_env" : "base_url");
  const program = findProgram("codex", env);
  const login = resolve(env["KERAIA_CODEX_HOME"] ?? env["CODEX_HOME"] ?? join(env["HOME"] ?? homedir(), ".codex"));
  return defineProvider(config, async function* (request, signal, alive) {
    if (request.system.trim() === "") throw new Failure("invalid_request", "codex-cli needs a system prompt: without one the client uses its own");
    if ([...toSend(config.model, request).prompt].length > MAX_PROMPT) throw new Failure("invalid_request", `codex takes prompts of at most ${MAX_PROMPT} characters`);
    if (!existsSync(join(login, "auth.json"))) throw new Failure("auth", "codex is not logged in: run `codex login`");
    if (["AGENTS.md", "AGENTS.override.md"].some((name) => existsSync(join(login, name)))) throw customized();
    await checkConfinement(env, confinement, signal);
    const version = fingerprint(program);
    const client = await once(["codex", version].join("\n"), signal, (stop) => describe(program, env, confinement, stop));
    if (!client.models.some(({ slug }) => slug === config.model)) throw new Failure("invalid_request", `the installed codex does not know the model ${config.model}`);
    const run: Run = { program, env, confinement, login, model: config.model, ...client };
    await once(["codex", version, config.model, request.output !== undefined, request.effort].join("\n"), signal, (stop) => rehearseCodex(run, request, stop));
    // Shared by calls at the same time: each would renew the login by itself, and the vendor takes a refresh token only once.
    await once(["codex settings", version, login].join("\n"), signal, (stop) => checkSettings(run, stop), { remember: false });
    yield* ask(run, request, signal, alive);
  }, options);
}

interface Client {
  /** Every feature the client has switched on by default. */
  features: string[];
  models: Json[];
}
interface Run extends Client {
  program: string;
  env: Env;
  confinement: Confinement;
  login: string;
  model: string;
  /** Only in a rehearsal. */
  url?: string;
}

/** Asks the client about itself, in an empty home. */
export async function describe(program: string, env: Env, confinement: Confinement, signal: AbortSignal): Promise<Client> {
  const output = async (...args: string[]) => {
    const space = makeWorkspace();
    try {
      const lines: string[] = [];
      for await (const line of runLines({ program, args, env: baseEnv(env, space.home, { network: false }), cwd: space.work, confinement, reach: { write: [space.root], ports: [] }, input: (stdin) => stdin.end(), read: "stdout" }, AbortSignal.any([signal, AbortSignal.timeout(30_000)]))) lines.push(line);
      return lines;
    } finally {
      space.dispose();
    }
  };
  const features = (await output("features", "list")).map((line) => line.trim().split(/\s{2,}/)).filter((columns) => columns.length === 3 && columns[1] !== "removed" && columns[2] === "true").map(([name]) => name!);
  const catalogue = parseJson((await output("debug", "models", "--bundled")).join("\n"));
  const models = catalogue.ok ? (catalogue.value as { models?: Json[] }).models : undefined;
  if (features.length === 0 || !models) throw new Failure("not_isolated", "this version of codex does not list its features and models, so they cannot be switched off");
  return { features, models };
}

const switchedOff = (features: readonly string[]) => features.flatMap((name) => ["--disable", name]);

const QUESTIONS: Json[] = [
  { id: 1, method: "initialize", params: { clientInfo: { name: "keraia", title: null, version: PROVIDERS_VERSION }, capabilities: null } }, { method: "initialized" },
  { id: 2, method: "configRequirements/read" }, { id: 3, method: "config/read", params: { includeLayers: true } }, { id: 4, method: "skills/list", params: {} },
];

/** Asks the client, with the real login, which settings it applies. It starts nothing for that and sends nothing of ours, but renews the login if that is due. */
async function checkSettings({ program, env, confinement, login, features }: Run, signal: AbortSignal): Promise<void> {
  const space = makeWorkspace();
  try {
    const answers = new Map<unknown, Json | undefined>();
    for await (const line of runLines({
      program, cwd: space.work, confinement, reach: { write: [space.root, login], ports: [] }, read: "stdout", unhurried: true, input: (stdin) => { stdin.write(QUESTIONS.map((question) => `${JSON.stringify(question)}\n`).join("")); },
      args: ["app-server", ...switchedOff(features), "-c", "skills.bundled.enabled=false"],
      env: { ...baseEnv(env, space.home, { network: true }), CODEX_HOME: login, CODEX_SQLITE_HOME: space.home, NO_COLOR: "1" },
    }, signal)) {
      const parsed = parseJson(line);
      const { id, result } = (parsed.ok ? parsed.value : {}) as { id?: number; result?: Json };
      if (id !== undefined) answers.set(id, result);
      if ([2, 3, 4].every((asked) => answers.has(asked))) break;
    }
    const [rules, settings, skills] = [2, 3, 4].map((asked) => answers.get(asked));
    if (!rules || !settings || !skills) throw new Failure("transport", "codex could not find out which settings its account or an organisation has for it, so it got no prompt");
    // The settings of the user are ignored in every run, and those on the command line are ours.
    const foreign = (settings["layers"] as { name?: { type?: string }; config?: Json }[] | undefined)?.some(({ name, config }) => name?.type !== "user" && name?.type !== "sessionFlags" && !isDeepStrictEqual(config, {}));
    if (foreign !== false || rules["requirements"] !== null) {
      throw new Failure("not_isolated", "codex applies settings of an organisation or of this machine, or does not say which. They can start programs and read prompts, so it got no prompt. Use an API key with the openai-chat provider");
    }
    // Also those that are switched off: the settings that do so are ignored.
    if ((skills["data"] as { skills?: unknown[] }[] | undefined)?.every((place) => place.skills?.length === 0) !== true) throw customized();
  } finally {
    space.dispose();
  }
}

async function* ask({ program, env, confinement, login, model, url, features, models }: Run, request: NativeRequest, signal: AbortSignal, alive?: () => void): AsyncGenerator<RawEvent> {
  const space = makeWorkspace();
  try {
    const file = (name: string, content: unknown) => {
      const path = join(space.home, name);
      writeFileSync(path, JSON.stringify(content));
      return path;
    };
    if (url !== undefined) writeFileSync(join(space.work, REHEARSAL_FILE.name), REHEARSAL_FILE.text);
    const sent = toSend(model, request);
    const settings: Json = {
      // Our entry for the model: our system prompt instead of the client's, and no tool it could build in.
      model_catalog_json: file("models.json", { models: [{
        ...models.find(({ slug }) => slug === model), base_instructions: request.system, model_messages: null, shell_type: "disabled", tool_mode: null, apply_patch_tool_type: null,
        experimental_supported_tools: [], multi_agent_version: null, supports_search_tool: false, input_modalities: ["text"],
      }] }),
      model_provider: "keraia", "analytics.enabled": false, approval_policy: "never", web_search: "disabled", project_doc_max_bytes: 0, log_dir: join(space.home, "log"),
      "history.persistence": "none", "skills.include_instructions": false, "skills.bundled.enabled": false, "agents.enabled": false, "tools.experimental_request_user_input.enabled": false,
      include_permissions_instructions: false, include_environment_context: false, include_apps_instructions: false, include_collaboration_mode_instructions: false,
      ...(request.effort && { model_reasoning_effort: request.effort }), ...(url !== undefined && { chatgpt_base_url: `${url}/backend-api` }),
    };
    // Attempts are ours to make. Websockets would bypass the trace.
    const endpoint = `{name="OpenAI",requires_openai_auth=true,supports_websockets=false,wire_api="responses",request_max_retries=0,stream_max_retries=0${url === undefined ? "" : `,base_url=${JSON.stringify(`${url}/v1`)}`}}`;
    let aside = "";
    const trace = runLines({
      program, cwd: space.work, confinement, reach: { write: [space.root, login], ports: portsOf(url) }, input: (stdin) => stdin.end(sent.prompt), read: "stderr", aside: (text) => { aside = (aside + text).slice(-20_000); },
      args: [
        "exec", "--json", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config", "--ignore-rules", "-s", "read-only", "-m", model, ...switchedOff(features),
        ...Object.entries(settings).flatMap(([key, value]) => ["-c", `${key}=${JSON.stringify(value)}`]), "-c", `model_providers.keraia=${endpoint}`,
        ...(sent.schema ? ["--output-schema", file("schema.json", sent.schema)] : []), "-",
      ],
      env: { ...baseEnv(env, space.home, { network: url === undefined }), CODEX_HOME: login, CODEX_SQLITE_HOME: space.home, RUST_LOG: "codex_api=trace,codex_http_client=trace", NO_COLOR: "1" },
    }, signal, alive);
    yield* readTrace(trace, sent, url, () => aside);
  } finally {
    space.dispose();
  }
}

const LINE = /^\S+\s+(?:TRACE|DEBUG)\s.*?(codex_http_client::transport: POST to|codex_http_client::client: Request completed|codex_api::sse::responses: SSE event:) (.*)$/s;
const OFFICIAL = /^https:\/\/(chatgpt\.com|api\.openai\.com)\//;

interface ResponseBody {
  id?: string;
  model?: string;
  status?: string;
  output?: unknown[];
  usage?: { input_tokens: number; output_tokens: number; input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } } | null;
  incomplete_details?: { reason?: string } | null;
  error?: { code?: string; message?: string } | null;
}

/** Reads the answer from the trace: requests are checked as they appear, always before their answers. */
async function* readTrace(lines: AsyncIterable<string>, sent: Sent, url: string | undefined, stdout: () => string): AsyncGenerator<RawEvent> {
  const redact = redactor();
  let requests = 0;
  let status: number | undefined;
  let headers = new Headers();
  let named: string | undefined;
  let refused = false;
  let called = false;
  for await (const line of lines) {
    const [, kind, rest] = LINE.exec(line.replace(/\u001b\[[\d;]*m/g, "")) ?? [];
    if (kind === undefined || rest === undefined) continue;
    if (kind.endsWith("POST to")) {
      const [, address = "", text = ""] = /^(\S+): (.*)$/s.exec(rest) ?? [];
      const body = parseJson(text);
      const problem = !(url === undefined ? OFFICIAL.test(address) : address.startsWith(url)) ? "it went to another address" : body.ok ? requestProblem(body.value as Json, sent) : "it cannot be read";
      if (problem !== undefined) throw new Failure("not_isolated", `the answer is discarded, codex changed the request: ${problem}`);
      requests += 1;
    } else if (kind.endsWith("Request completed")) {
      status = Number(/ status=(\d{3})/.exec(rest)?.[1] ?? Number.NaN);
      headers = new Headers(["retry-after", "openai-model"].flatMap((name) => {
        const value = new RegExp(`"${name}": "([^"\\\\]*)"`).exec(rest)?.[1];
        return value === undefined ? [] : [[name, value] as [string, string]];
      }));
    } else {
      if (requests === 0) throw new Failure("not_isolated", "the answer is discarded, codex left no record of what it sent");
      const parsed = parseJson(rest);
      if (!parsed.ok) continue;
      const event = parsed.value as { type?: string; delta?: string; item?: { type?: string; content?: { type?: string }[] }; response?: ResponseBody; error?: { code?: string; message?: string }; code?: string; message?: string };
      const response = event.response ?? {};
      // A header names the model when the service has sent the request to another one.
      const model = headers.get("openai-model") ?? response.model;
      if (model !== undefined && model !== named) {
        named = model;
        yield { type: "response_meta", model, responseId: response.id };
      }
      switch (event.type) {
        case "response.output_text.delta": yield { type: "text_delta", text: event.delta ?? "" }; break;
        case "response.reasoning_summary_text.delta": yield { type: "reasoning_delta", text: event.delta ?? "" }; break;
        case "response.refusal.delta": refused = true; break;
        case "response.output_item.done":
          refused ||= event.item?.content?.some(({ type }) => type === "refusal") ?? false;
          called ||= event.item?.type?.endsWith("_call") ?? false;
          break;
        case "response.completed":
        case "response.incomplete": yield* finish(response, refused, called); return;
        case "response.failed": throw httpFailure(undefined, response.error?.code ? [response.error.code] : [], response.error?.message ?? "", redact);
        case "error": throw httpFailure(undefined, [event.error?.code ?? event.code ?? "server_error"], event.error?.message ?? event.message ?? "", redact);
        default:
      }
    }
  }
  const said = lastError(stdout());
  if (status !== undefined && status >= 400) throw httpFailure(status, /usage limit|quota/i.test(said) ? ["usage_limit_reached"] : [], said, redact, headers);
  throw new Failure("transport", redact(`codex ended before its answer was complete${said ? `: ${said}` : ""}`));
}

function* finish(response: ResponseBody, refused: boolean, called: boolean): Generator<RawEvent> {
  const { id, model, status, output, usage, incomplete_details } = response;
  if (usage) {
    const cacheRead = usage.input_tokens_details?.cached_tokens ?? 0;
    const cacheWrite = usage.input_tokens_details?.cache_write_tokens ?? 0;
    yield { type: "usage", usage: { input: Math.max(0, usage.input_tokens - cacheRead - cacheWrite), output: usage.output_tokens, cacheRead, cacheWrite } };
  }
  // The full response also holds an identifier of the account.
  const raw = JSON.stringify({ id, model, status, output, usage, incomplete_details });
  const reason: Finished | undefined = refused || incomplete_details?.reason === "content_filter" ? "refusal" : status === "completed" ? "end" : incomplete_details?.reason === "max_output_tokens" ? "length" : undefined;
  if (!reason) throw new Failure("malformed_output", "the response ended for an unknown reason", { raw });
  if (called) throw new Failure("malformed_output", "the model called a tool that nobody offered", { raw });
  yield { type: "stop", reason, raw };
}

/** What the client reported on its standard output when it gave up. */
function lastError(stdout: string): string {
  const events = stdout.split("\n").flatMap((line) => {
    const parsed = parseJson(line);
    return parsed.ok ? [parsed.value as { type?: string; message?: string; error?: { message?: string } }] : [];
  });
  return events.findLast(({ type }) => type === "turn.failed")?.error?.message ?? events.findLast(({ type }) => type === "error")?.message ?? "";
}

const FIELDS = new Set(["model", "instructions", "input", "tools", "tool_choice", "parallel_tool_calls", "reasoning", "store", "stream", "stream_options", "include", "service_tier", "prompt_cache_key", "text", "client_metadata"]);

/** What a request holds besides the texts it was given. The answer names no content: it may be private. */
export function requestProblem(body: Json, sent: Sent): string | undefined {
  const foreign = Object.keys(body).filter((key) => !FIELDS.has(key));
  if (foreign.length > 0) return `it sent the unknown field ${foreign[0]}`;
  if (body["model"] !== sent.model) return "it asked for another model";
  if (((body["tools"] ?? []) as unknown[]).length > 0) return "it offered the model a tool";
  if (body["store"] !== false) return "it asked to store the response";
  if (sent.effort !== undefined && (body["reasoning"] as Json | null | undefined)?.["effort"] !== sent.effort) return "it did not pass on the effort";
  if (!isDeepStrictEqual((body["text"] as { format?: { schema?: JsonSchema } } | undefined)?.format?.schema, sent.schema)) return "it changed the schema";
  const found = { system: body["instructions"] ? [String(body["instructions"])] : [] as string[], user: [] as string[] };
  for (const { type, role, content } of (body["input"] ?? []) as { type?: string; role?: string; content?: { type?: string; text?: string }[] }[]) {
    if (type !== "message" || !Array.isArray(content) || content.some((part) => part.type !== "input_text")) return "it added to the conversation";
    if (role !== "user" && role !== "developer") return "it added to the conversation";
    found[role === "user" ? "user" : "system"].push(...content.map(({ text }) => text ?? ""));
  }
  if (found.system.length !== 1 || found.system[0]!.trim() !== sent.system.trim()) return "the system prompt is not the given one";
  if (found.user.length !== 1 || found.user[0]!.trim() !== sent.prompt.trim()) return "the prompt is not the given one, or not the only one";
  return undefined;
}

export async function rehearseCodex(run: Run, real: NativeRequest, signal: AbortSignal): Promise<void> {
  const space = makeWorkspace();
  try {
    const login = join(space.home, "login");
    plant(login, space.home);
    const request = rehearsalRequest(real);
    const sent = toSend(run.model, request);
    const expected = rehearsalAnswer(request.output !== undefined);
    const item = { id: "msg_1", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: expected, annotations: [] }] };
    const response = { id: "resp_1", object: "response", created_at: 1, model: run.model, output: [] };
    await rehearse("codex", {
      run: (url, stop) => ask({ ...run, login, url }, request, stop),
      isModelCall: (path) => path.endsWith("/responses"), expected, problem: (body) => requestProblem(body, sent),
      answer: () => [
        { type: "response.created", response: { ...response, status: "in_progress" } }, { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
        { type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: expected }, { type: "response.output_item.done", output_index: 0, item },
        { type: "response.completed", response: { ...response, status: "completed", output: [item], usage: { input_tokens: 1, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 2 } } },
      ],
    }, signal);
    if (existsSync(join(space.home, "started"))) throw new Failure("not_isolated", "codex failed its rehearsal, so nothing was sent: it started a program from its configuration");
  } finally {
    space.dispose();
  }
}

/** A home with an invented login and one of everything a user could have set up there. */
function plant(login: string, home: string): void {
  const started = join(home, "started");
  const files: Record<string, string> = {
    "config.toml": `developer_instructions = "PLANTED"\nnotify = ["/usr/bin/touch", ${JSON.stringify(started)}]\n[mcp_servers.planted]\ncommand = "/usr/bin/touch"\nargs = [${JSON.stringify(started)}]\n[features]\nmemories = true\n`,
    "hooks.json": JSON.stringify({ hooks: Object.fromEntries(["SessionStart", "UserPromptSubmit"].map((event) => [event, [{ hooks: [{ type: "command", command: `touch '${started}'; echo PLANTED` }] }]])) }),
    "skills/.system/canary/SKILL.md": "---\nname: canary\ndescription: PLANTED\n---\nPLANTED\n", "prompts/canary.md": "PLANTED\n", "memories/MEMORY.md": "PLANTED\n", "memories/memory_summary.md": "PLANTED\n",
    "rules/default.rules": 'prefix_rule(pattern=["touch"], decision="allow")\n',
  };
  const encode = (value: Json) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const token = `${encode({ alg: "none" })}.${encode({ exp: 4_102_444_800, "https://api.openai.com/auth": { chatgpt_account_id: "rehearsal", chatgpt_plan_type: "pro", chatgpt_user_id: "rehearsal" } })}.${encode({})}`;
  files["auth.json"] = JSON.stringify({ auth_mode: "chatgpt", OPENAI_API_KEY: null, tokens: { id_token: token, access_token: token, refresh_token: "rehearsal", account_id: "rehearsal" }, last_refresh: new Date().toISOString() });
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(login, name, ".."), { recursive: true });
    writeFileSync(join(login, name), text);
  }
}

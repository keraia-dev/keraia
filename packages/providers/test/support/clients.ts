// SPDX-License-Identifier: AGPL-3.0-only

// Installs stand-ins for the command-line clients on a PATH of the test's own. They speak the
// protocols recorded from the real ones and misbehave on demand; the real ones are tried in
// cli/claude-installed.test.ts and cli/codex-installed.test.ts.

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { endCodex } from "../../src/cli/codex-app.ts";
import type { Confinement } from "../../src/cli/confine.ts";
import { findProgram } from "../../src/cli/process.ts";
import type { Asked, Item, Login, Place, Says } from "./client-laws.ts";
import { type Answer, json } from "./server.ts";
import { type Hit, vendor } from "./vendor.ts";

/** Waits for something the package does after it has given its answer. */
export async function until(done: () => boolean): Promise<boolean> {
  for (let waited = 0; waited < 5_000 && !done(); waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
  return done();
}

/** Everything the package writes in the meantime goes to a directory of its own, so that leftovers can be counted. */
export async function inOwnTemp<T>(work: (directory: string) => Promise<T>): Promise<T> {
  const before = process.env["TMPDIR"];
  const directory = mkdtempSync(join(tmpdir(), "keraia-test-tmp-"));
  process.env["TMPDIR"] = directory;
  try {
    return await work(directory);
  } finally {
    if (before === undefined) delete process.env["TMPDIR"];
    else process.env["TMPDIR"] = before;
    rmSync(directory, { recursive: true, force: true });
  }
}
/** The directories of clients that have not ended yet. */
export const workspaces = (directory: string) => readdirSync(directory).filter((name) => name.startsWith("keraia-cli-"));

/** What one start of a stand-in saw. */
export interface Start {
  args: string[];
  env: Record<string, string>;
  files: string[];
  /** The prompt, or nothing if it never got one. */
  input?: string;
  pid: number;
  /** A process the stand-in has started. */
  helper?: number;
}

export interface Installed extends Disposable {
  env: Record<string, string>;
  /** Lets the stand-in write down what it saw. */
  confinement: Confinement;
  /** A home directory with a login, as Codex keeps it. */
  login: string;
  /** Starts that were not a rehearsal and not a question about the client itself. */
  live(): Start[];
  /** Whether the client went on working after its first answer. */
  wentOn(): boolean;
}

export function install(client: "claude" | "codex", mode = "clean"): Installed {
  const root = mkdtempSync(join(tmpdir(), "keraia-test-"));
  const bin = join(root, "bin");
  const login = join(root, "login");
  const log = join(root, "starts.jsonl");
  const went = join(root, "went-on");
  for (const path of [bin, login]) mkdirSync(path);
  writeFileSync(join(login, "auth.json"), "{}");
  const program = join(bin, client);
  writeFileSync(program, `#!/bin/sh\nexec '${process.execPath}' '${join(import.meta.dirname, `stand-in-${client}.ts`)}' '${mode}' '${log}' '${went}' "$@"\n`);
  chmodSync(program, 0o755);
  return {
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: "/nonexistent-home", CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-LIVETOKEN", KERAIA_CODEX_HOME: login, ANTHROPIC_API_KEY: "other-key-1", OPENAI_API_KEY: "other-key-2", SSH_AUTH_SOCK: "/private/agent", CLAUDE_CODE_EXTRA_BODY: "{}" },
    login, confinement: { open: { write: [root] } },
    live() {
      const starts = new Map<number, Start>();
      for (const line of existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []) {
        const entry = JSON.parse(line) as Start;
        starts.set(entry.pid, { ...starts.get(entry.pid), ...entry });
      }
      return [...starts.values()];
    },
    wentOn: () => existsSync(went),
    [Symbol.dispose]: () => rmSync(root, { recursive: true, force: true }),
  };
}

// ---- A person who uses Codex, and its vendor on this machine. For the installed client and for the stand-in.

type Json = Record<string, any>;

export const CODEX_MODEL = "gpt-6.2-sol";
export const CODEX_ADDRESS = "Ada.Walrus@example.org";
/** Where the installed one is, together with what it needs to run. */
export function installedCodex(): { path: string } | undefined {
  try {
    return { path: [dirname(findProgram("codex", process.env)), dirname(findProgram("node", process.env)), "/usr/bin", "/bin"].join(delimiter) };
  } catch {
    return undefined;
  }
}

const encoded = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
/** A sign-in of nobody. Its access ends when `exp` says. */
export const codexToken = (exp: number, plan = "pro"): string => `${encoded({ alg: "none" })}.${encoded({ exp, email: CODEX_ADDRESS, "https://api.openai.com/auth": { chatgpt_account_id: "invented", chatgpt_plan_type: plan, chatgpt_user_id: "invented" } })}.${encoded({})}`;
const LATER = 4_102_444_800;
export const LONG_AGO = 1_700_000_000;
const saved = (token: string, refresh: string, at: Date) => JSON.stringify({ auth_mode: "chatgpt", OPENAI_API_KEY: null, tokens: { id_token: token, access_token: token, refresh_token: refresh, account_id: "invented" }, last_refresh: at.toISOString() });
/** What the client keeps for a person who has signed in with a plan. All of it is invented. */
export const codexSignIn = (): string => saved(codexToken(LATER), "first", new Date());

export const isModelCall = ({ method, path }: Hit): boolean => method === "POST" && path.split("?")[0]!.endsWith("/responses");
const readJson = (text: string): unknown => { try { return JSON.parse(text); } catch { return text; } };
/** The conversation in a request of Codex, as the laws read it. */
export function readCodex(body: Json): Asked {
  const input = body["input"] as Json[];
  const textOf = ({ content }: Json) => (content as { text: string }[]).map(({ text }) => text).join("");
  const tools = [...body["tools"] ?? [], ...input.flatMap((item) => (item["type"] === "additional_tools" ? item["tools"] : []))].flatMap((tool: Json) => (tool["type"] === "namespace" ? tool["tools"] : [tool])) as Json[];
  return {
    model: body["model"], system: [body["instructions"], ...input.filter(({ type, role }) => type === "message" && role === "developer").map(textOf)].filter(Boolean).join("\n"),
    tools: tools.map(({ name, description, parameters }) => ({ name, description, parameters })),
    items: input.flatMap((item): Item[] => {
      switch (item["type"]) {
        case "additional_tools": case "reasoning": return [];
        case "function_call": return [{ call: item["call_id"], name: item["name"], arguments: readJson(item["arguments"]) }];
        case "function_call_output": return [{ result: item["call_id"], text: item["output"], error: false }];
        default: return item["role"] === "developer" ? [] : [item["role"] === "assistant" ? { model: textOf(item) } : { user: textOf(item) }];
      }
    }),
  };
}

let made = 0;
export const codexText = (text: string): Json => ({ id: `msg_${made += 1}`, type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] });
export const codexCall = (call_id: string, name: string, args: unknown): Json => ({ id: `fc_${made += 1}`, type: "function_call", call_id, name, arguments: typeof args === "string" ? args : JSON.stringify(args), status: "completed" });
/** The events of an answer. `ending` is what the last one says besides. */
export function codexEvents(items: readonly Json[], { ending = {}, model = CODEX_MODEL, input = 100 }: { ending?: Json; model?: string; input?: number } = {}): Json[] {
  const response = { id: `resp_${made += 1}`, object: "response", created_at: 1, model, output: [], safety_identifier: "account-1234" };
  const isCut = ending["incomplete_details"] !== undefined;
  return [
    { type: "response.created", response: { ...response, status: "in_progress" } },
    ...items.flatMap((item, output_index) => [
      { type: "response.output_item.added", output_index, item: { ...item, ...(item["content"] && { content: [] }) } },
      ...((item["content"] ?? []) as Json[]).map((part) => (part["type"] === "refusal" ? { type: "response.refusal.delta", item_id: item["id"], output_index, content_index: 0, delta: part["refusal"] } : { type: "response.output_text.delta", item_id: item["id"], output_index, content_index: 0, delta: part["text"] })),
      { type: "response.output_item.done", output_index, item },
    ]),
    { type: isCut ? "response.incomplete" : "response.completed", response: { ...response, status: isCut ? "incomplete" : "completed", ...ending, output: items, usage: { input_tokens: input, input_tokens_details: { cached_tokens: 60, cache_write_tokens: 10 }, output_tokens: 7, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: input + 7 } } },
  ];
}
/** Sends the events as the vendor does, and is silent before the one with the number `before`. */
export const codexStream = (events: readonly Json[], { headers = {}, before = -1, ms = 0 }: { headers?: Record<string, string>; before?: number; ms?: number } = {}): Answer => (response) => {
  response.writeHead(200, { "content-type": "text/event-stream", ...headers });
  const send = (some: readonly Json[]) => { for (const event of some) response.write(`event: ${event["type"]}\ndata: ${JSON.stringify(event)}\n\n`); };
  if (before < 0) {
    send(events);
    return void response.end();
  }
  send(events.slice(0, before));
  const timer = setTimeout(() => { send(events.slice(before)); response.end(); }, ms);
  response.once("close", () => clearTimeout(timer));
};
function codexSays({ text, calls = [], ends, pauseMs = 0 }: Says): Answer {
  const items = [...(text === undefined ? [] : [codexText(text)]), ...calls.map(({ id, name, arguments: args }) => codexCall(id, name, args))];
  const reason = ends === "length" ? "max_output_tokens" : ends === "refusal" ? "content_filter" : undefined;
  // After the text of the first part.
  return codexStream(codexEvents(items, reason ? { ending: { incomplete_details: { reason } } } : {}), pauseMs > 0 ? { before: 3, ms: pauseMs } : {});
}

export interface CodexPlace extends Place {
  /** The home of the person, and in it the folder of the client. */
  home: string;
  folder: string;
  hits: readonly Hit[];
}
export interface CodexPlaceOptions {
  /** The folders for programs. */
  path: string;
  answer: (asked: Asked, count: number, hit: Hit) => Says | Answer;
  login?: Login;
  /** When the access that is saved ends, instead of `login`. */
  exp?: number;
  /** What the person has bought. Only for some the client asks for settings of an organisation. */
  plan?: string;
  /** Sets up more in the folder of the client. */
  plant?: (place: { home: string; folder: string }) => void;
  /** Answers other requests, or leaves them. */
  other?: (hit: Hit) => Answer | undefined;
  /** How long the vendor needs to renew a sign-in. */
  renewsInMs?: number;
}

/** The vendor accepts each refresh token once, which is the hardest case. Nobody knows whether the real one does. */
export async function codexPlace({ path, answer, login = "good", exp, plan, plant, other, renewsInMs = 0 }: CodexPlaceOptions): Promise<CodexPlace> {
  const valid = new Set(["first"]);
  const asked: Asked[] = [];
  let renewed = 0;
  const server = await vendor((hit) => {
    const own = other?.(hit);
    if (own) return own;
    if (hit.host === "auth.openai.com" && hit.path === "/oauth/token") {
      const isGood = valid.delete((JSON.parse(hit.body) as { refresh_token: string }).refresh_token);
      renewed += 1;
      const next = `next-${renewed}`;
      if (isGood) valid.add(next);
      const token = codexToken(LATER + renewed);
      const reply = isGood ? json(200, { id_token: token, access_token: token, refresh_token: next }) : json(401, { error: { code: "refresh_token_reused", message: "used before" } });
      return (response, seen) => void setTimeout(() => reply(response, seen), renewsInMs);
    }
    if (isModelCall(hit)) {
      asked.push(readCodex(JSON.parse(hit.body) as Json));
      const said = answer(asked.at(-1)!, asked.length - 1, hit);
      return typeof said === "function" ? said : codexSays(said);
    }
    return hit.path.includes("/accounts/check") ? json(200, { accounts: [{ id: "invented", workspace_backend_origin: "https://chatgpt.com", account_routing_override: "NO_CONSTRAINT" }] }) : undefined;
  });
  const root = realpathSync(mkdtempSync(join(tmpdir(), "keraia-codex-")));
  const [home, folder] = [join(root, "home"), join(root, "home/.codex")];
  mkdirSync(folder, { recursive: true });
  const auth = join(folder, "auth.json");
  if (exp !== undefined || login === "good" || login === "expired") writeFileSync(auth, saved(codexToken(exp ?? (login === "good" ? LATER : LONG_AGO), plan), "first", new Date(login === "expired" ? 0 : Date.now())), { mode: 0o600 });
  if (login === "key") writeFileSync(auth, JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "sk-invented-for-a-test" }), { mode: 0o600 });
  plant?.({ home, folder });
  return {
    env: { PATH: path, HOME: home, ...server.env }, confinement: { keychain: false, open: { ports: server.confinement.open!.ports!, write: [root] } }, home, folder, hits: server.hits,
    asked: () => asked, heard: () => server.hits.map((hit) => JSON.stringify(hit)).join("\n"), renewals: () => renewed,
    loginWorks: () => valid.has((JSON.parse(readFileSync(auth, "utf8")) as { tokens: { refresh_token: string } }).tokens.refresh_token),
    async [Symbol.asyncDispose]() {
      await endCodex({ HOME: home });
      await server[Symbol.asyncDispose]();
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    },
  };
}

/** Answers of the vendor that are none, and what is made of each: the kind, words of the detail, and whether the time to wait is known. The same for the installed client and for the stand-in. */
export const CODEX_FAILURES: readonly [what: string, answer: Answer, kind: string, says: RegExp, waits?: number][] = [
  ["the plan is used up", (response, seen) => {
    for (const [name, value] of Object.entries({ "x-codex-primary-used-percent": "100", "x-codex-primary-reset-at": String(resetsAt()), "x-codex-secondary-used-percent": "40", "x-codex-secondary-reset-at": String(resetsAt() + 90_000) })) response.setHeader(name, value);
    json(429, { error: { type: "usage_limit_reached", message: "The usage limit has been reached", plan_type: "pro", resets_at: resetsAt() } })(response, seen);
  }, "quota", /^the limit of the Codex plan is used up until \d{4}-\d\d-\d\dT/, 3_600_000],
  ["the plan is used up, and only the words name the time", (response, seen) => json(429, { error: { type: "usage_limit_reached", message: "The usage limit has been reached", plan_type: "pro", resets_at: resetsAt() } })(response, seen), "quota", /used up until \d{4}-/, 3_600_000],
  ["too many requests", (response, seen) => { response.setHeader("retry-after", "7"); json(429, { error: { type: "rate_limit_exceeded", message: "slow down" } })(response, seen); }, "rate_limited", /429/, 7_000],
  ["the prompt is too long", json(400, { error: { code: "context_length_exceeded", type: "invalid_request_error", message: "Your input exceeds the context window of this model." } }), "invalid_request", /^the prompt is too long/],
  ["the plan does not have the model", json(400, { error: { type: "invalid_request_error", message: "The 'gpt-6.2-sol' model is not supported when using Codex with a ChatGPT account." } }), "invalid_request", /not supported/],
  ["the server fails", json(500, { error: { type: "server_error", message: "sk-proj-abcdefgh failed" } }), "server_error", /./],
  ["the stream breaks off", codexStream(codexEvents([codexText("Never")]).slice(0, 4)), "transport", /disconnected/],
  ["the stream says that it failed", codexStream([codexEvents([])[0]!, { type: "response.failed", response: { id: "resp_x", status: "failed", error: { code: "context_length_exceeded", message: "Your input exceeds the context window of this model." } } }]), "invalid_request", /too long/],
];
const resetsAt = () => Math.floor(Date.now() / 1_000) + 3_600;

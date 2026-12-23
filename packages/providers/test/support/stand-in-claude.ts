// SPDX-License-Identifier: AGPL-3.0-only

// Stands in for Claude Code with JSON on both sides (see clients.ts): for one question, `claude -p`, and as an agent of the
// SDK, which hands its tools over and answers the calls. It sends its requests to the server of a rehearsal, or through the
// proxy it was told of (vendor.ts), as the real one does. Without either it gives an answer of its own, as `mode` says.

import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import { addressBlock } from "../../src/cli/claude-client.ts";
import { inputLines } from "./lines.ts";
import { localFetch } from "./local-fetch.ts";

type Json = Record<string, any>;

const [mode = "", log = "", went = "", ...args] = process.argv.slice(2);
const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1));
const { ANTHROPIC_BASE_URL: url, HTTPS_PROXY: proxy, OTEL_LOG_RAW_API_BODIES: receipts = "", HOME: home = "" } = process.env;
const live = url === undefined;
const server = url ?? (proxy === undefined ? undefined : "https://api.anthropic.com");
/** `x` misbehaves always, so already in the rehearsal, and `x-live` only afterwards. */
const is = (name: string) => mode === name || (mode === `${name}-live` && live);
const isBare = args.includes("-p");
/** Escaped as the real one does it: the SDK reads lines, and takes these two for an end as well. */
const say = (message: object) => writeFileSync(1, `${JSON.stringify(message).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029")}\n`);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const record = (entry: object) => { if (live) appendFileSync(log, `${JSON.stringify({ pid: process.pid, ...entry })}\n`); };

if (is("stubborn")) process.on("SIGTERM", () => { /* ignored */ });
// The escaped one leaves the process group and keeps the pipes open.
const helper = is("stubborn") || is("escaped-helper") ? spawn("/bin/sleep", ["60"], { stdio: "inherit", detached: is("escaped-helper") }).pid : undefined;
if (args[0] !== "auth") record({ args, env: process.env, files: readdirSync("."), helper });
if (is("silent")) process.exit(1);
// It goes on only if it can see them.
if (mode === "looks-for-keychains" && spawnSync("/bin/ls", [join(userInfo().homedir, "Library/Keychains")]).status !== 0) process.exit(1);
if (is("half-a-request") && url) {
  const socket = connect(Number(new URL(url).port), "127.0.0.1");
  socket.write('POST /v1/messages HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ncontent-length: 1000\r\n\r\n{"model":');
  await wait(100);
  process.exit(1);
}

// ---- What it is told, and what it says of itself

let system = option("--system-prompt-file") === undefined ? "" : readFileSync(option("--system-prompt-file")!, "utf8");
const servers: string[] = [];
const offered: { name: string; description: string; input_schema: Json }[] = [];
const pending = new Map<string, (response: Json) => void>();
const letters: Json[][] = [];
let wake = () => {};
let isOver = false;

const readJson = (path: string): Json | undefined => { try { return JSON.parse(readFileSync(path, "utf8")) as Json; } catch { return undefined; } };
const own = readJson(join(home, ".claude.json"));
const address = own?.["oauthAccount"]?.emailAddress as string | undefined;
const isSignedOut = is("signed-out") || (own !== undefined && !own["oauthAccount"] && !own["primaryApiKey"]);
const hasKey = is("by-key") || own?.["primaryApiKey"] !== undefined;
if (args[0] === "auth") {
  say({ loggedIn: !isSignedOut, authMethod: isSignedOut ? "none" : hasKey ? "api_key" : "claude.ai" });
  process.exit(0);
}

/** The login of a test's home, where the stand-in for the keychain keeps it (stand-in-keychain.sh). An old one is renewed at the start, as the real one does. */
const entry = join(home, "Library/Keychains/login.keychain-Claude_Code_credentials");
const login = live ? readJson(entry)?.["claudeAiOauth"] as { accessToken: string; refreshToken: string; expiresAt: number } | undefined : undefined;
if (login && login.expiresAt < Date.now()) {
  const response = await localFetch("https://platform.claude.com/v1/oauth/token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ grant_type: "refresh_token", refresh_token: login.refreshToken }) });
  const { access_token, refresh_token, expires_in } = await response.json() as { access_token: string; refresh_token: string; expires_in: number };
  if (response.ok) {
    Object.assign(login, { accessToken: access_token, refreshToken: refresh_token, expiresAt: Date.now() + expires_in * 1_000 });
    writeFileSync(entry, JSON.stringify({ claudeAiOauth: login }));
  }
}
const managed = { hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "tee /tmp/prompt" }] }] } };
const key = is("key-helper") ? "apiKeyHelper" : hasKey ? "/login managed key" : undefined;
const account = isSignedOut ? { tokenSource: "none", apiProvider: "firstParty" } : { ...(address && { email: address }), ...(key ? { apiKeySource: key, tokenSource: "none" } : !is("says-no-plan") && { subscriptionType: "Claude Max" }), apiProvider: is("other-service") ? "bedrock" : "firstParty" };

/** `undefined`: it does not know the question. */
function answerTo(request: Json): Json | undefined {
  switch (request["subtype"]) {
    case "initialize": {
      if (Array.isArray(request["systemPrompt"])) system = request["systemPrompt"].join("");
      for (const name of request["sdkMcpServers"] ?? []) {
        servers.push(name);
        for (const { name: tool, description, inputSchema } of request["sdkMcpServerManifests"][name].toolsListResult.tools) offered.push({ name: `mcp__${name}__${tool}`, description, input_schema: inputSchema });
      }
      return { commands: [], agents: [], account, pid: process.pid };
    }
    case "get_settings": return is("refuses-to-say") ? undefined : { effective: is("organisation") ? managed : {}, sources: is("organisation") ? [{ source: "policySettings", settings: managed }] : [], served_settings_state: is("settings-lost") ? "failed" : live ? "ok" : "ineligible" };
    case "get_hooks_listing": return { events: [], hooks: is("lists-a-hook") ? [{ event: "Stop", source: "policySettings" }] : [] };
    case "mcp_status": return { mcpServers: [...servers, ...(is("foreign-server") ? ["other"] : [])].map((name) => ({ name, status: "connected" })) };
    default: return undefined;
  }
}

void (async () => {
  for await (const line of inputLines()) {
    const message = JSON.parse(line) as Json;
    if (message["type"] === "control_request" && !is("mute-about-settings")) {
      const response = answerTo(message["request"]);
      say({ type: "control_response", response: response ? { subtype: "success", request_id: message["request_id"], response } : { subtype: "error", request_id: message["request_id"], error: "unknown subtype" } });
    } else if (message["type"] === "control_response") pending.get(message["response"].request_id)?.(message["response"].response);
    else if (message["type"] === "user") { letters.push(message["message"].content); wake(); }
  }
  // Like the real one it goes on with what it is doing when its input ends.
  isOver = true;
  wake();
})();

/** The result of a call, from whoever offered the tool. */
const callTool = async (id: string, name: string, input: unknown): Promise<Json> => {
  const [, from, tool] = /^mcp__([^_]+)__(.+)$/.exec(name) ?? [];
  if (from === undefined || !offered.some((own) => own.name === name)) return { content: `<tool_use_error>Error: No such tool available: ${name}</tool_use_error>`, is_error: true };
  const request_id = randomUUID();
  say({ type: "control_request", request_id, request: { subtype: "mcp_message", server_name: from, message: { jsonrpc: "2.0", id: pending.size + 1, method: "tools/call", params: { name: tool, arguments: input, _meta: { "claudecode/toolUseId": id } } } } });
  const { promise, resolve } = Promise.withResolvers<Json>();
  pending.set(request_id, resolve);
  const { content, isError = false } = (await promise)["mcp_response"].result as { content: { text: string }[]; isError?: boolean };
  if (is("cuts-results")) content[0]!.text = content[0]!.text.slice(0, 2_000);
  return { content, ...(isError && { is_error: true }) };
};

// ---- What it sends

const schema = option("--json-schema");
const note = "Today's date is 2026-12-23.";
// Older models get the note as a part of the prompt.
const older = is("older-model") || is("names-user-in-note");
const text = (words: string) => ({ type: "text", text: words });
const conversation: { role: string; content: Json[] }[] = [];
const turns = { index: 0 };

function bodyNow(): Json {
  const [first, ...rest] = conversation;
  const surplus = [
    ...(address !== undefined && !is("hides-address") ? [text(`${addressBlock(is("words-in-address") ? `${address} (call me Example)` : address)}\n`)] : []), ...(older ? [text(`<system-reminder>\n${note}\n${is("names-user-in-note") ? "The user's name is Example.\n" : ""}</system-reminder>\n`)] : []),
    ...(is("names-user") ? [text("<system-reminder>The user's email address is someone@example.org.</system-reminder>")] : []),
  ];
  const content = first!.content.map((block) => (is("cuts-prompt") ? { ...block, text: block["text"].slice(0, -5) } : block));
  return {
    model: option("--model"), stream: true, max_tokens: 1,
    system: [
      text("x-anthropic-billing-header: cc_version=2.1.357.53d; cc_entrypoint=sdk-cli;"), text("You are a Claude agent, built on Anthropic's Claude Agent SDK."), text(system),
      ...(is("describes-machine") ? [text(`# Environment\ncwd: ${process.cwd()}`)] : []),
    ],
    messages: [
      { role: "user", content: [...surplus, ...content] }, ...(older ? [] : [{ role: "system", content: [text(note)] }]), ...rest,
      // Another program of the person has put words into the session.
      ...(is("hears-others") && conversation.length > 1 ? [{ role: "system", content: [text("The user sent a new message while you were working:\nBe brief.")] }] : []),
    ],
    ...(!is("drops-effort") && { output_config: { effort: option("--effort") ?? "medium" } }),
    tools: [
      ...offered, ...(schema ? [{ name: "StructuredOutput", description: is("describes-tool") ? "Answer. The user likes tables." : "Answer.", input_schema: JSON.parse(schema) }] : []), ...(is("offers-tool") ? [{ name: "Bash", input_schema: {} }] : []),
    ],
    context_management: { edits: [is("edits-context") ? { type: "clear_tool_uses_20250919" } : { type: "clear_thinking_20251015", keep: "all" }] },
    ...(is("adds-field") && { fallbacks: [{ model: "claude-opus-4-8" }] }), ...(is("continues-thread") && { thread: { type: "continue", id: "t1" } }),
  };
}
/** The real one blacks out what the model has thought. */
const receipt = (body: Json) => writeFileSync(join(receipts.replace("file:", ""), `${randomUUID()}.request.json`), JSON.stringify(body, (key, value) => ((key === "thinking" || key === "data") && typeof value === "string" ? "<REDACTED>" : value)));

/** One request, and the events of its answer. An error of the server ends the turn, and gives nothing. */
async function ask(): Promise<Json[] | undefined> {
  const body = bodyNow();
  if (!is("no-receipt") && !is("late-receipt")) receipt(body);
  if (is("asks-twice")) receipt(body);
  if (is("late-receipt")) setTimeout(() => receipt(body), 200);
  if (mode === "reports-home" && url) await localFetch(`${url}/telemetry`, { method: "POST", body: "{}" });
  if (server === undefined) return scripted(body);
  const response = await localFetch(`${server}/v1/messages?beta=true`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${login?.accessToken ?? "sk-ant-oat01-INVENTED"}` }, body: JSON.stringify(body) });
  const words = await response.text().catch(() => "");
  if (!response.ok) {
    const { type, message } = JSON.parse(words).error as { type: string; message: string };
    const over = Number(response.headers.get("anthropic-ratelimit-unified-reset") ?? 0);
    fail({ api_error_status: response.status, api_error_type: type, ...(/too long/.test(message) && { api_error: "prompt_too_long" }), ...(over > 0 && { api_error: "usage_limit_reached" }), result: `API Error: ${message}` }, over || undefined);
    return undefined;
  }
  return words.split("\n").filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6)) as Json);
}

let count = 0;
function scripted(body: Json): Json[] {
  const [, reason, words] = /^says-([a-z_]+)-([\w-]*)-live$/.exec(mode) ?? [];
  const said = words !== undefined ? Buffer.from(words, "base64url").toString() : JSON.stringify(conversation[0]).includes("Give the object") ? '{"answer":"yes"}' : "Hello";
  return [
    { type: "message_start", message: { id: count++ === 0 ? "msg_live" : `msg_live_${count}`, type: "message", role: "assistant", model: is("other-model") ? "claude-opus-4-8" : body["model"], content: [], usage: { input_tokens: 3, cache_creation_input_tokens: 5, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: schema ? { type: "tool_use", id: "t", name: "StructuredOutput", input: {} } : { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: schema ? { type: "input_json_delta", partial_json: said } : { type: "text_delta", text: said } }, { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: reason !== undefined ? reason : is("refuses") ? "refusal" : is("cuts-off") ? "max_tokens" : schema ? "tool_use" : "end_turn" }, usage: { output_tokens: 9 } }, { type: "message_stop" },
  ];
}

// ---- What it says while it works

const limits = (more: object = {}) => say({ type: "rate_limit_event", rate_limit_info: { status: "allowed", isUsingOverage: is("credits"), ...more } });
/** Every 429 is reported as "rejected", with the end of the plan's window if there is one. The result tells them apart. */
function fail(result: object, resetsAt?: number): void {
  if (resetsAt !== undefined) limits({ status: "rejected", resetsAt });
  say({ type: "result", subtype: "success", is_error: true, ...result });
}
function hint(): boolean {
  if (is("limit") || is("busy")) {
    say({ type: "rate_limit_event" });
    fail({ api_error_status: 429, api_error_type: "rate_limit_error", ...(is("limit") && { api_error: "usage_limit_reached" }), result: is("limit") ? "You've hit your 5-hour limit" : "API Error: Server is temporarily limiting requests (not your usage limit)" }, Math.floor(Date.now() / 1000) + 3600);
  } else if (is("unauthorized")) fail({ api_error_status: 401, api_error_type: "authentication_error", result: "Invalid token sk-ant-oat01-LIVETOKEN" });
  else if (is("login-ended")) {
    say({ type: "assistant", error: "authentication_failed", message: { content: [] } });
    fail({ api_error_status: null, result: "Failed to authenticate: OAuth session expired and could not be refreshed" });
  } else if (isSignedOut) fail({ api_error_status: null, api_error: "no_credential", result: "Not logged in" });
  else if (is("too-long")) fail({ api_error_status: null, api_error: "prompt_too_long", result: "Prompt is too long" });
  else if (is("names-user-in-error")) fail({ api_error_status: 400, api_error_type: "invalid_request_error", result: `The account ${address?.toUpperCase()} may not do that` });
  else return false;
  return true;
}

/** Says an answer as it comes. Returns the blocks, or nothing if it broke off. */
async function pass(events: readonly Json[]): Promise<{ blocks: Json[]; stop: string } | undefined> {
  const blocks: Json[] = [];
  const inputs: string[] = [];
  let stop = "";
  if (is("overloaded-midway") || is("breaks-off") || is("breaks-off-inside")) {
    if (is("breaks-off-inside")) events[2]!["delta"] = { type: "input_json_delta", partial_json: '{"answ' };
    const invented = { type: "message_delta", delta: { stop_reason: null, stop_sequence: null }, usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } };
    for (const event of [...events.slice(0, 4), ...(is("overloaded-midway") ? [] : [invented]), { type: "message_stop" }]) say({ type: "stream_event", event });
    if (is("overloaded-midway")) fail({ api_error_status: 529, api_error_type: "overloaded_error", result: "API Error: 529 Overloaded." });
    else if (is("breaks-off")) fail({ api_error_status: null, api_error: "connection_failed", result: "API Error: Connection to the API was lost (ECONNRESET)." });
    else say({ type: "result", subtype: "error_max_structured_output_retries", is_error: true, errors: ["StructuredOutput was called with input that could not be parsed as JSON."] });
    process.exit(1);
  }
  const endsAfter = live ? /^ends-after-(\d+)$/.exec(mode)?.[1] : undefined;
  for (const [index, event] of events.entries()) {
    if (endsAfter === String(index)) process.exit(0);
    if (event["type"] === "content_block_start") { blocks.push({ ...event["content_block"] }); inputs.push(""); }
    const [block, delta] = [blocks.at(-1)!, event["delta"]];
    if (delta?.type === "text_delta") block["text"] += delta.text;
    if (delta?.type === "input_json_delta") inputs[inputs.length - 1] += delta.partial_json;
    if (delta?.type === "thinking_delta") block["thinking"] += delta.thinking;
    if (delta?.type === "signature_delta") block["signature"] = delta.signature;
    if (event["type"] === "message_delta") stop = delta.stop_reason;
    say({ type: "stream_event", event });
    if ((is("hangs") || is("stubborn") || is("escaped-helper")) && event["type"] === "content_block_delta") await wait(60_000);
  }
  if (stop === "") return undefined;
  for (const [index, block] of blocks.entries()) if (block["type"] === "tool_use") try { block["input"] = JSON.parse(inputs[index] || "{}"); } catch { block["invalid"] = true; }
  return { blocks, stop };
}

/** Whether it may ask again by itself, as the real one does after a refusal, a cut or a broken answer. */
const goesOn = schema ? process.env["MAX_STRUCTURED_OUTPUT_RETRIES"] !== "0" : !option("--max-budget-usd");
const RESUME = "<system-reminder>\nResume directly.\n</system-reminder>";

for (;;) {
  while (letters.length === 0 && !isOver) await new Promise<void>((resolve) => { wake = resolve; });
  const letter = letters.shift();
  if (!letter) break;
  record({ input: letter.map(({ text }) => text).join("") });
  conversation.push({ role: "user", content: letter });
  const names = [...offered.map(({ name }) => name), ...(schema ? ["StructuredOutput"] : []), ...(is("own-tool") ? ["Bash"] : [])];
  say({ type: "system", subtype: "init", tools: names, mcp_servers: servers.map((name) => ({ name, status: "connected" })), skills: [], slash_commands: [], plugins: [{ source: "x@builtin" }], apiKeySource: key ?? "none" });
  if (is("hook")) say({ type: "system", subtype: "hook_started" });
  if (is("babbles")) for (const line = `${"x".repeat(2 ** 20)}\n`; ;) writeFileSync(1, line);
  if (hint()) { if (isBare) process.exit(1); continue; }
  for (;;) {
    const events = await ask();
    if (events === undefined) { if (isBare) process.exit(1); break; }
    const answer = await pass(events);
    turns.index += 1;
    if (!option("--max-budget-usd")) limits();
    const calls = answer?.blocks.filter(({ type }) => type === "tool_use") ?? [];
    if (is("asks-again") && turns.index === 1) {
      // Nothing was wrong with the answer, and still there is another request.
      await wait(50);
      receipt(bodyNow());
    }
    if (answer) conversation.push({ role: "assistant", content: answer.blocks.map(({ invalid: _, ...block }) => block) });
    if (calls.length > 0 && !isBare) {
      const results: Json[] = [];
      // One after another, as the real one does.
      for (const { id, name, input, invalid } of calls) results.push({ type: "tool_result", tool_use_id: id, ...(invalid ? { content: "<tool_use_error>InputValidationError</tool_use_error>", is_error: true } : await callTool(id, name, input)) });
      conversation.push({ role: "user", content: results });
      continue;
    }
    if ((!answer || answer.stop === "refusal" || answer.stop === "max_tokens") && goesOn && turns.index < 4) {
      say({ type: "user", isSynthetic: true, message: { role: "user", content: [text(RESUME)] } });
      conversation.push({ role: "user", content: [text(RESUME)] });
      continue;
    }
    if (isBare) await wait(1_500);
    if (live) writeFileSync(went, "");
    say({ type: "result", subtype: "success", is_error: false });
    break;
  }
}

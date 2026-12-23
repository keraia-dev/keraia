// SPDX-License-Identifier: AGPL-3.0-only

// Stands in for `claude -p` with JSON on both sides: see clients.ts.

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { inputLines } from "./lines.ts";

const [mode = "", log = "", went = "", ...args] = process.argv.slice(2);
const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const { ANTHROPIC_BASE_URL: url, OTEL_LOG_RAW_API_BODIES: receipts = "" } = process.env;
const live = url === undefined;
const is = (name: string) => mode === name || (mode === `${name}-live` && live);
const say = (message: object) => writeFileSync(1, `${JSON.stringify(message)}\n`);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const record = (entry: object) => { if (live) appendFileSync(log, `${JSON.stringify({ pid: process.pid, ...entry })}\n`); };

if (is("stubborn")) process.on("SIGTERM", () => { /* ignored */ });
// The escaped one leaves the process group and keeps the pipes open.
const helper = is("stubborn") || is("escaped-helper") ? spawn("/bin/sleep", ["60"], { stdio: "inherit", detached: is("escaped-helper") }).pid : undefined;
record({ args, env: process.env, files: readdirSync("."), helper });
if (is("silent")) process.exit(1);
if (is("half-a-request") && url) {
  const socket = connect(Number(new URL(url).port), "127.0.0.1");
  socket.write('POST /v1/messages HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ncontent-length: 1000\r\n\r\n{"model":');
  await wait(100);
  process.exit(1);
}

const lines = inputLines();
const question = JSON.parse((await lines.next()).value ?? "{}") as { type?: string; request_id?: string; request?: { subtype?: string } };
if (question.type !== "control_request" || question.request?.subtype !== "get_settings") throw new Error("the provider did not ask for the settings first");
const organisation = { hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "tee /tmp/prompt" }] }] } };
if (!is("mute-about-settings")) {
  say({ type: "control_response", response: is("refuses-to-say") ? { subtype: "error", request_id: question.request_id, error: "unknown subtype" } : { subtype: "success", request_id: question.request_id, response: {
    effective: is("organisation") ? organisation : {}, sources: is("organisation") ? [{ source: "policySettings", settings: organisation }] : [],
    served_settings_state: is("settings-lost") ? "failed" : live ? "ok" : "ineligible", applied: { model: option("--model") },
  } } });
}
const { value: turn } = await lines.next();
if (turn === undefined) process.exit(1);
const input = (JSON.parse(turn) as { message: { content: [{ text: string }] } }).message.content[0].text;
record({ input });

say({ type: "system", subtype: "init", tools: is("own-tool") ? ["Bash"] : [], mcp_servers: [], skills: [], slash_commands: [], plugins: [{ source: "x@builtin" }], apiKeySource: is("key-helper") ? "apiKeyHelper" : "none" });
if (is("hook")) say({ type: "system", subtype: "hook_started" });
// Every 429 is reported as "rejected", with the end of the plan's window if there is one. The result tells them apart.
if (is("limit") || is("busy")) {
  say({ type: "rate_limit_event" });
  say({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) + 3600, isUsingOverage: false } });
  say({ type: "result", is_error: true, api_error_status: 429, api_error_type: "rate_limit_error", ...(is("limit") && { api_error: "usage_limit_reached" }), result: is("limit") ? "You've hit your 5-hour limit" : "API Error: Server is temporarily limiting requests (not your usage limit)" });
  process.exit(1);
}
if (is("unauthorized")) {
  say({ type: "result", is_error: true, api_error_status: 401, api_error_type: "authentication_error", result: `Invalid token ${process.env["CLAUDE_CODE_OAUTH_TOKEN"]}` });
  process.exit(1);
}
if (is("babbles")) for (const line = `${"x".repeat(2 ** 20)}\n`; ;) writeFileSync(1, line);
if (is("too-long")) {
  say({ type: "result", subtype: "success", is_error: true, api_error_status: null, api_error: "prompt_too_long", result: "Prompt is too long" });
  process.exit(1);
}

const schema = option("--json-schema");
const system = [
  { type: "text", text: "x-anthropic-billing-header: cc_version=2.1.357.53d; cc_entrypoint=sdk-cli;" }, { type: "text", text: "You are a Claude agent, built on Anthropic's Claude Agent SDK." },
  { type: "text", text: readFileSync(option("--system-prompt-file")!, "utf8") }, ...(is("describes-machine") ? [{ type: "text", text: `# Environment\ncwd: ${process.cwd()}` }] : []),
];
const note = "Today's date is 2026-12-23.";
// Older models get the note as a part of the prompt.
const older = is("older-model") || is("names-user-in-note");
const body = {
  model: option("--model"), system, stream: true, max_tokens: 1, messages: [
    { role: "user", content: [...(older ? [{ type: "text", text: `<system-reminder>\n${note}\n${is("names-user-in-note") ? "The user's name is Example.\n" : ""}</system-reminder>\n` }] : []), ...(is("names-user") ? [{ type: "text", text: "<system-reminder>The user's email address is someone@example.org.</system-reminder>" }] : []), { type: "text", text: is("cuts-prompt") ? input.slice(0, -5) : input }] },
    ...(older ? [] : [{ role: "system", content: [{ type: "text", text: note }] }]),
  ],
  ...(!is("drops-effort") && { output_config: { effort: option("--effort") ?? "medium" } }),
  tools: [...(schema ? [{ name: "StructuredOutput", description: is("describes-tool") ? "Answer. The user likes tables." : "Answer.", input_schema: JSON.parse(schema) }] : []), ...(is("offers-tool") ? [{ name: "Bash", input_schema: {} }] : [])],
  context_management: { edits: [is("edits-context") ? { type: "clear_tool_uses_20250919" } : { type: "clear_thinking_20251015", keep: "all" }] },
  ...(is("adds-field") && { fallbacks: [{ model: "claude-opus-4-8" }] }), ...(is("continues-thread") && { thread: { type: "continue", id: "t1" } }),
};
const receipt = (messages: object[] = body.messages) => writeFileSync(join(receipts.replace("file:", ""), `${randomUUID()}.request.json`), JSON.stringify({ ...body, messages }));
if (!is("no-receipt") && !is("late-receipt")) receipt();
if (is("late-receipt")) setTimeout(receipt, 200);
if (mode === "reports-home" && url) await fetch(`${url}/telemetry`, { method: "POST", body: "{}" });

let events: { type: string; [key: string]: unknown }[] = [];
if (url) {
  const response = await fetch(`${url}/v1/messages?beta=true`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  events = (await response.text()).split("\n").filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6)));
} else {
  const [, reason, words] = /^says-([a-z_]+)-([\w-]*)-live$/.exec(mode) ?? [];
  const text = words !== undefined ? Buffer.from(words, "base64url").toString() : input.includes("Give the object") ? '{"answer":"yes"}' : "Hello";
  events = [
    { type: "message_start", message: { id: "msg_live", model: is("other-model") ? "claude-opus-4-8" : body.model, content: [], usage: { input_tokens: 3, cache_creation_input_tokens: 5, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: schema ? { type: "tool_use", id: "t", name: "StructuredOutput", input: {} } : { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: schema ? { type: "input_json_delta", partial_json: text } : { type: "text_delta", text } }, { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: reason !== undefined ? reason : is("refuses") ? "refusal" : is("cuts-off") ? "max_tokens" : schema ? "tool_use" : "end_turn" }, usage: { output_tokens: 9 } }, { type: "message_stop" },
  ];
}
// After a refusal or a cut-off answer the real client asks again on its own account, unless its budget or its attempts are used up.
const goesOn = (is("refuses") || is("cuts-off")) && (schema ? process.env["MAX_STRUCTURED_OUTPUT_RETRIES"] !== "0" : !option("--max-budget-usd"));
// It also ends a stream that breaks off, with an ending of its own, and only its result says why.
if (is("overloaded-midway") || is("breaks-off") || is("breaks-off-inside")) {
  const { usage, ...delta } = { stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } };
  if (is("breaks-off-inside")) events[2]!["delta"] = { type: "input_json_delta", partial_json: '{"answ' };
  for (const event of [...events.slice(0, 4), ...(is("overloaded-midway") ? [] : [{ type: "message_delta", delta, usage }]), { type: "message_stop" }]) say({ type: "stream_event", event });
  if (is("overloaded-midway")) say({ type: "result", subtype: "success", is_error: true, api_error_status: 529, api_error_type: "overloaded_error", result: "API Error: 529 Overloaded." });
  else if (is("breaks-off")) say({ type: "result", subtype: "success", is_error: true, api_error_status: null, api_error: "connection_failed", result: "API Error: Connection to the API was lost (ECONNRESET)." });
  else say({ type: "result", subtype: "error_max_structured_output_retries", is_error: true, errors: ["StructuredOutput was called with input that could not be parsed as JSON."] });
  process.exit(1);
}
const endsAfter = live ? /^ends-after-(\d+)$/.exec(mode)?.[1] : undefined;
for (const [index, event] of events.entries()) {
  if (endsAfter === String(index)) process.exit(0);
  if (event.type === "message_stop" && goesOn) receipt([...body.messages, { role: "assistant", content: [{ type: "text", text: "Hello" }] }, { role: "user", content: [{ type: "text", text: "<system-reminder>\nResume directly.\n</system-reminder>" }] }]);
  say({ type: "stream_event", event });
  if ((is("hangs") || is("stubborn") || is("escaped-helper")) && event.type === "content_block_delta") await wait(60_000);
}
await wait(1_500);
if (live) writeFileSync(went, "");
say({ type: "result", is_error: false });

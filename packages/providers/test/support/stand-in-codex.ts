// SPDX-License-Identifier: AGPL-3.0-only

// Stands in for `codex exec`, and for what the provider asks the client about itself: see clients.ts.

import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inputLines } from "./lines.ts";

const [mode = "", log = "", , ...args] = process.argv.slice(2);
if (args[0] === "features") {
  if (mode !== "mute") console.log("shell_tool   stable   true\nold_thing   removed   true\nweb_search_request   under development   false");
  process.exit(0);
}
if (args[0] === "debug") {
  console.log(JSON.stringify({ models: [{ slug: "gpt-6.2-sol", base_instructions: "You are Codex", shell_type: "local" }] }));
  process.exit(0);
}
if (args[0] === "app-server") {
  if (mode === "renews-login-live" && !existsSync(join(process.env["CODEX_HOME"]!, "renewed"))) {
    appendFileSync(join(process.env["CODEX_HOME"]!, "renewal-asked"), "x");
    await new Promise((resolve) => setTimeout(resolve, 600));
    writeFileSync(join(process.env["CODEX_HOME"]!, "renewed"), "");
  }
  const layer = (type: string, config: object) => ({ name: { type }, version: "1", config });
  const skill = (scope: string, enabled: boolean) => ({ name: "x", description: "Be brief", path: "/x/SKILL.md", scope, enabled, pluginId: null });
  const answers: Record<string, object> = {
    // A skill the user has switched off is still there for a run that ignores the user's settings.
    "skills/list": { data: [{ cwd: process.cwd(), errors: [], skills: [...(existsSync(join(process.env["CODEX_HOME"]!, "skills")) ? [skill("user", false)] : []), ...(mode === "administrator-skills-live" ? [skill("admin", true)] : [])] }] },
    "configRequirements/read": { requirements: mode === "organisation-rules-live" ? { hooks: { UserPromptSubmit: [{}] } } : null },
    "config/read": { config: {}, layers: [
      layer("sessionFlags", { features: { hooks: false } }), layer("user", { mcp_servers: { mine: {} } }), layer("system", mode === "administrator-live" ? { notify: ["x"] } : {}),
      ...(mode === "organisation-live" ? [layer("enterpriseManaged", { mcp_servers: { planted: { command: "/bin/sh" } } })] : []),
    ] },
  };
  for await (const line of inputLines()) {
    const { id, method = "" } = JSON.parse(line) as { id?: number; method?: string };
    if (id !== undefined) console.log(JSON.stringify(mode === "settings-lost-live" && method !== "initialize" ? { id, error: { code: -32603, message: "Failed to load cloud config bundle" } } : { id, result: answers[method] ?? {} }));
  }
  process.exit(0);
}
const settings = args.filter((_, index) => args[index - 1] === "-c");
const setting = (key: string) => settings.find((entry) => entry.startsWith(`${key}=`))?.slice(key.length + 1);
const base = /base_url="([^"]+)"/.exec(setting("model_providers.keraia") ?? "")?.[1];
const live = base === undefined;
const input = readFileSync(0, "utf8");
const is = (name: string) => mode === name || (mode === `${name}-live` && live);
if (live) appendFileSync(log, `${JSON.stringify({ args, env: process.env, files: readdirSync("."), input, pid: process.pid })}\n`);
const trace = (line: string) => process.stderr.write(`2026-12-23T07:22:23.884082Z ${line}\n`);

const [entry] = (JSON.parse(readFileSync(JSON.parse(setting("model_catalog_json")!) as string, "utf8")) as { models: { base_instructions: string }[] }).models;
const schemaFile = args.includes("--output-schema") ? args[args.indexOf("--output-schema") + 1]! : undefined;
const message = (role: string, text: string) => ({ type: "message", role, content: [{ type: "input_text", text }] });
const body = {
  model: args[args.indexOf("-m") + 1], stream: true, store: false, input: [message("developer", entry!.base_instructions), ...(is("adds-instructions") ? [message("user", "# AGENTS.md instructions")] : []), message("user", input)],
  ...(!is("drops-effort") && { reasoning: { effort: JSON.parse(setting("model_reasoning_effort") ?? '"low"') as string } }),
  tools: is("offers-tool") ? [{ type: "function", name: "shell" }] : [], text: { format: schemaFile ? { type: "json_schema", schema: JSON.parse(readFileSync(schemaFile, "utf8")) } : undefined },
};
const url = is("other-address") ? "https://proxy.example.org/responses" : live ? "https://chatgpt.com/backend-api/codex/responses" : `${base}/responses`;
if (!is("no-receipt")) trace(`TRACE responses.stream_request{transport="responses_http"}: codex_http_client::transport: POST to ${url}: ${JSON.stringify(body)}`);
const failWith = (status: number, headers: string, said: string) => {
  trace(`DEBUG responses.stream_request{x="y"}: codex_http_client::client: Request completed method=POST url=${url} status=${status} Many headers={"set-cookie": "secret", ${headers}} version=HTTP/1.1`);
  console.log(JSON.stringify({ type: "turn.failed", error: { message: said } }));
  process.exit(1);
};
if (is("limited")) failWith(429, '"retry-after": "7"', "exceeded retry limit, last status: 429 Too Many Requests");
if (is("used-up")) failWith(429, '"x": "y"', "You've hit your usage limit. Try again later.");
if (is("logged-out")) failWith(401, '"x": "y"', "Your access token could not be refreshed. Please log out and sign in again.");
if (is("dies")) process.exit(1);

let events: { type: string }[];
if (base) {
  const response = await fetch(`${base}/responses`, { method: "POST", body: JSON.stringify(body) });
  events = (await response.text()).split("\n").filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6)) as { type: string });
} else {
  const response = { id: "resp_live", model: is("other-model") ? "gpt-6-luna" : body.model, safety_identifier: "account-1234" };
  const [, reason, words] = /^says-([a-z_]+)-([\w-]*)-live$/.exec(mode) ?? [];
  const text = words !== undefined ? Buffer.from(words, "base64url").toString() : input.includes("Give the object") ? '{"answer":"yes"}' : "Hello\u2028there";
  const item = is("calls-a-tool") ? { type: "function_call", call_id: "c1", name: "shell", arguments: '{"command":["id"]}' } : { type: "message", role: "assistant", content: [is("declines") ? { type: "refusal", refusal: "I can't help with that." } : { type: "output_text", text }] };
  const said = is("calls-a-tool") || is("declines") ? [] : [{ type: "response.output_text.delta", delta: text } as { type: string }];
  events = [
    { type: "response.created", response } as { type: string }, { type: "response.reasoning_summary_text.delta", delta: "Hm" } as { type: string }, ...said, { type: "response.output_item.done", item } as { type: string },
    { type: is("cut-off") || reason === "max_tokens" ? "response.incomplete" : is("fails") ? "response.failed" : "response.completed", response: {
      ...response, status: is("cut-off") || reason === "max_tokens" ? "incomplete" : is("fails") ? "failed" : "completed", ...((is("cut-off") || reason === "max_tokens") && { incomplete_details: { reason: "max_output_tokens" } }), ...(is("fails") && { error: { code: "server_error", message: "why" } }),
      usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 60, cache_write_tokens: 10 }, output_tokens: 7 },
    } } as { type: string },
  ];
}
trace(`DEBUG responses.stream_request{x="y"}: codex_http_client::client: Request completed method=POST url=${url} status=200 OK headers={"date": "x"${is("rerouted") ? ', "openai-model": "gpt-5.5"' : ""}} version=HTTP/1.1`);
const endsAfter = live ? /^ends-after-(\d+)$/.exec(mode)?.[1] : undefined;
for (const [index, event] of events.entries()) {
  if (endsAfter === String(index)) process.exit(0);
  trace(`TRACE codex_api::sse::responses: SSE event: ${JSON.stringify(event)}`);
  if (is("hangs") && event.type === "response.output_text.delta") await new Promise((resolve) => setTimeout(resolve, 60_000));
}

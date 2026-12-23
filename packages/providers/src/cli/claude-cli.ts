// SPDX-License-Identifier: AGPL-3.0-only

// The installed Claude Code client in its non-interactive mode, for people with a subscription
// (spec 7.6). It gets a configuration directory of its own, so it needs the token that
// `claude setup-token` prints: with the usual login it writes the account's e-mail address into the
// prompt. The token goes from the environment to the client and nowhere else.
//
// An organisation can send the client settings that no switch turns off: hooks that read the prompt,
// programs that supply keys, another address for requests. It gets them only from the vendor's own
// server, so a rehearsal cannot show them. Therefore the client is started without a prompt, asked
// for the settings it applies, and gets the prompt only if there are none.

import type Anthropic from "@anthropic-ai/sdk";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import { readMessage } from "../anthropic.ts";
import { Failure, ProviderConfigError, type Redact, httpFailure, readKey, redactor } from "../failure.ts";
import { type NativeRequest, callAsText } from "../lower.ts";
import { isSameModel } from "../models.ts";
import { parseJson } from "../schema.ts";
import { type RawEvent, type StreamOptions, defineProvider } from "../stream.ts";
import type { ModelConfig, Provider } from "../types.ts";
import type { Confinement } from "./confine.ts";
import { checkConfinement } from "./probe.ts";
import { type Env, baseEnv, findProgram, fingerprint, makeWorkspace, runLines } from "./process.ts";
import { type Json, REHEARSAL_FILE, type Sent, once, portsOf, rehearsalAnswer, rehearsalRequest, rehearse, toSend } from "./rehearsal.ts";

const ANSWER_TOOL = "StructuredOutput";

export function claudeCli(config: ModelConfig, env: Env, { confinement = {}, ...options }: StreamOptions & { confinement?: Confinement } = {}): Provider {
  if (config.base_url !== undefined) throw new ProviderConfigError("claude-cli talks to Anthropic only: leave base_url out", "base_url");
  const program = findProgram("claude", env);
  const token = readKey(env, config.api_key_env ?? "CLAUDE_CODE_OAUTH_TOKEN");
  const client = { program, env, model: config.model, confinement };
  return defineProvider(config, async function* (request, signal, alive) {
    if (request.system.trim() === "") throw new Failure("invalid_request", "claude-cli needs a system prompt: without one the client uses its own");
    await checkConfinement(env, confinement, signal);
    const constants = await once(["claude", fingerprint(program), config.model, request.output !== undefined, request.effort].join("\n"), signal, (stop) => rehearseClaude(client, request, stop));
    yield* ask({ ...client, token, constants, redact: redactor(token) }, request, signal, alive);
  }, { ...options, secret: token });
}

interface Run {
  program: string;
  env: Env;
  confinement: Confinement;
  model: string;
  token: string;
  /** Only in a rehearsal. */
  url?: string;
  /** What the client added of its own in the rehearsal; it must not add anything else now. */
  constants?: string;
  redact: Redact;
}

const asLine = (message: Json) => `${JSON.stringify(message)}\n`;

async function* ask({ program, env, confinement, model, token, url, constants, redact }: Run, request: NativeRequest, signal: AbortSignal, alive?: () => void): AsyncGenerator<RawEvent> {
  const space = makeWorkspace();
  try {
    const receipts = join(space.home, "receipts");
    const systemFile = join(space.home, "system.txt");
    mkdirSync(receipts);
    writeFileSync(systemFile, request.system);
    if (url !== undefined) writeFileSync(join(space.work, REHEARSAL_FILE.name), REHEARSAL_FILE.text);
    const sent = toSend(model, request);
    let input: Writable | undefined;
    const lines = runLines({
      program, cwd: space.work, confinement, reach: { write: [space.root], ports: portsOf(url) }, read: "stdout",
      input: (stdin) => { input = stdin; stdin.write(asLine({ type: "control_request", request_id: "settings", request: { subtype: "get_settings" } })); },
      args: [
        "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--include-hook-events", "--safe-mode", "--setting-sources", "", "--strict-mcp-config", "--tools", "",
        "--disable-slash-commands", "--no-session-persistence", "--no-chrome", "--system-prompt-file", systemFile, "--model", model,
        ...(request.effort ? ["--effort", request.effort] : []), // The first answer uses the budget up. With a schema that would lose its end, and the attempts below do the same.
        ...(sent.schema ? ["--json-schema", JSON.stringify(sent.schema)] : ["--max-budget-usd", "0.000001"]),
      ],
      env: {
        ...baseEnv(env, space.home, { network: url === undefined }), CLAUDE_CONFIG_DIR: join(space.home, "config"), CLAUDE_CODE_OAUTH_TOKEN: token, ...(url !== undefined && { ANTHROPIC_BASE_URL: url }),
        // The client would describe the machine; the rehearsal fails if this switch stops working.
        CLAUDE_CODE_DISABLE_ENVIRONMENT_INFO: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        // Otherwise `@path` in the prompt, which holds text from sources, makes the client read that file into it, tools or not.
        CLAUDE_CODE_DISABLE_ATTACHMENTS: "1",
        // Attempts are ours to make: no second request after an error, a refusal or a cut-off answer, and no other model instead of the given one.
        CLAUDE_CODE_MAX_RETRIES: "0", CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: "1", MAX_STRUCTURED_OUTPUT_RETRIES: "0",
        CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "1", CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK: "1", CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(request.maxOutput),
        // Documented: writes every request it sends into a file.
        CLAUDE_CODE_ENABLE_TELEMETRY: "1", OTEL_LOG_RAW_API_BODIES: `file:${receipts}`,
      },
    }, signal, alive);
    const handOver = () => input?.end(asLine({ type: "user", message: { role: "user", content: [{ type: "text", text: sent.prompt }] } }));
    const answer = readMessage(messageEvents(lines, handOver, () => checkReceipts(receipts, sent, constants), redact));
    for await (const event of sent.schema ? callAsText(answer, ANSWER_TOOL) : answer) {
      if (event.type !== "stop") yield event;
      // The next request carries the conversation as text, so the native turn is of no use.
      else yield { type: "stop", reason: event.reason, raw: event.raw };
    }
  } finally {
    space.dispose();
  }
}

/** The first answer of the model, as the API sent it. */
async function* messageEvents(lines: AsyncIterable<string>, handOver: () => void, check: () => Promise<void>, redact: Redact): AsyncGenerator<Anthropic.RawMessageStreamEvent> {
  let resetsAt: number | undefined;
  let ended = false;
  for await (const line of lines) {
    const parsed = parseJson(line);
    if (!parsed.ok) continue;
    const message = parsed.value as Json;
    if (message["type"] === "control_response") {
      checkSettings(message["response"] as Json);
      handOver();
    } else if (message["type"] === "system") {
      const surplus = foundTools(message);
      if (surplus !== undefined) throw new Failure("not_isolated", surplus);
    } else if (message["type"] === "stream_event") {
      const event = message["event"] as Anthropic.RawMessageStreamEvent;
      // The client gives a stream that broke off an ending of its own, without a reason and with a usage of zero. Its result says what happened.
      if (event.type === "message_delta") ended = event.delta.stop_reason !== null;
      if (!ended && (event.type === "message_delta" || event.type === "message_stop")) continue;
      // Before anything of the answer is passed on, and again when the client can send no more.
      if (event.type === "message_start" || event.type === "message_stop") await check();
      yield event;
      if (event.type === "message_stop") return;
    } else if (message["type"] === "rate_limit_event") {
      resetsAt = (message["rate_limit_info"] as { resetsAt?: number } | undefined)?.resetsAt;
    } else if (message["type"] === "result") {
      if (message["subtype"] === "error_max_structured_output_retries") throw new Failure("malformed_output", "claude got no valid JSON object from the model: the answer was cut off, refused or of another form", { raw: JSON.stringify(message["errors"]) });
      const { api_error_status: status, api_error_type: type, api_error: error, result } = message as { api_error_status?: number | null; api_error_type?: string | null; api_error?: string; result?: string };
      // Every 429 is a rejected request; only this tells a plan that is used up from a server that is busy.
      if (error === "usage_limit_reached") throw new Failure("quota", `the plan's limit is used up${resetsAt ? ` until ${new Date(resetsAt * 1000).toISOString()}` : ""}`, resetsAt ? { retryAfterMs: Math.max(0, resetsAt * 1000 - Date.now()) } : {});
      if (status) throw httpFailure(status, type ? [type] : [], result ?? "", redact);
      if (error === "prompt_too_long") throw new Failure("invalid_request", "the prompt is longer than claude accepts for this model");
      throw new Failure("transport", redact(`claude gave no complete answer${result ? `: ${result}` : ""}`));
    }
  }
  throw new Failure("transport", "claude ended before its answer was complete");
}

/** The client answers this itself, after it has asked its server. If it could not, it says so, and would go on without the settings. */
function checkSettings({ subtype, response }: Json): void {
  const { effective, sources, served_settings_state: state } = (response ?? {}) as Json;
  if (subtype !== "success" || !isDeepStrictEqual([effective, sources], [{}, []])) {
    throw new Failure("not_isolated", "claude applies settings of an organisation or of this machine, or does not say which. They can start programs and read prompts, so it got no prompt. Use an API key with the anthropic provider");
  }
  // `ineligible`: there is no organisation, or the server is not the vendor's, as in the rehearsal.
  if (state !== "ok" && state !== "ineligible") throw new Failure("transport", "claude could not find out whether an organisation has settings for it, so it got no prompt");
}

function foundTools(message: Json): string | undefined {
  if (message["subtype"] === "init") {
    const { tools = [], mcp_servers = [], skills = [], slash_commands = [], plugins = [], apiKeySource } = message as { tools?: string[]; mcp_servers?: unknown[]; skills?: unknown[]; slash_commands?: unknown[]; plugins?: { source?: string }[]; apiKeySource?: string };
    if (apiKeySource !== "none") return "claude took a key from somewhere else";
    if (tools.some((name) => name !== ANSWER_TOOL) || mcp_servers.length > 0) return "claude started with tools of its own";
    if (skills.length > 0 || slash_commands.length > 0 || plugins.some(({ source }) => !source?.endsWith("@builtin"))) return "claude started with skills, commands or plugins";
  }
  return String(message["subtype"]).startsWith("hook_") ? "claude ran a hook" : undefined;
}

const RECEIPT_WAIT_MS = 3_000;

/** Reads what the client really sent. No receipt counts as a bad one. */
async function checkReceipts(directory: string, sent: Sent, constants: string | undefined): Promise<void> {
  for (let waited = 0; ; waited += 50) {
    const files = readdirSync(directory).filter((name) => name.endsWith(".request.json"));
    const bodies = files.map((name) => parseJson(readFileSync(join(directory, name), "utf8")));
    if (bodies.length > 0 && bodies.every((body) => body.ok)) {
      for (const body of bodies) {
        const request = (body as { value: Json }).value;
        const problem = requestProblem(request, sent) ?? (constants !== undefined && constants !== clientConstants(request) ? "it is not built like the one in the rehearsal" : undefined);
        if (problem !== undefined) throw new Failure("not_isolated", `the answer is discarded, claude changed the request: ${problem}`);
      }
      return;
    }
    if (waited >= RECEIPT_WAIT_MS) throw new Failure("not_isolated", "the answer is discarded, claude left no record of what it sent");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const FIELDS = new Set(["model", "messages", "system", "tools", "tool_choice", "betas", "metadata", "max_tokens", "thinking", "context_management", "output_config", "diagnostics", "stream"]);
/** The two lines every request of the client begins with. */
const CLIENT_LINE = /^(x-anthropic-billing-header:( [a-z_]+=[\w.-]+;)+|You are a Claude agent, built on Anthropic's Claude Agent SDK\.)$/;
/** The one note that cannot be switched off; some models get it in tags. The time zone is UTC, so it says nothing about the place. */
const NOTE = /^(<system-reminder>\s*)?(<total_tokens>\d+ tokens left<\/total_tokens>\s+)?Today's date is \d{4}-\d{2}-\d{2}\.(\s*<\/system-reminder>)?$/;
const CLIENT_TOOLS = new Set([ANSWER_TOOL, "DeferredToolPlaceholder"]);

/** What a request holds besides the texts it was given. The answer names no content: it may be private. */
export function requestProblem(body: Json, sent: Sent): string | undefined {
  const foreign = Object.keys(body).filter((key) => !FIELDS.has(key));
  if (foreign.length > 0) return `it sent the unknown field ${foreign[0]}`;
  if (typeof body["model"] !== "string" || !isSameModel(sent.model, body["model"])) return "it asked for another model";
  const system = texts(body["system"]);
  if (system?.filter((text) => text.trim() === sent.system.trim()).length !== 1) return "the system prompt is not the given one";
  if (system.some((text) => text.trim() !== sent.system.trim() && !CLIENT_LINE.test(text.trim()))) return "it added to the system prompt";
  let prompts = 0;
  for (const { role, content } of (body["messages"] ?? []) as { role: string; content: unknown }[]) {
    for (const text of texts(content) ?? [undefined]) {
      if (role === "user" && text?.trim() === sent.prompt.trim()) prompts += 1;
      else if (role === "assistant" || text === undefined || !NOTE.test(text.trim())) return "it added to the conversation";
    }
  }
  if (prompts !== 1) return "the prompt is not the given one";
  if (sent.effort !== undefined && (body["output_config"] as Json | undefined)?.["effort"] !== sent.effort) return "it did not pass on the effort";
  for (const tool of (body["tools"] ?? []) as Json[]) {
    if (!CLIENT_TOOLS.has(String(tool["name"]))) return "it offered the model a tool";
    if (tool["name"] === ANSWER_TOOL && !isDeepStrictEqual(tool["input_schema"], sent.schema)) return "it changed the schema";
  }
  return undefined;
}

/** What the client decides by itself and what does not depend on the request. */
const clientConstants = (body: Json) => JSON.stringify([((body["tools"] ?? []) as Json[]).map(({ input_schema: _, ...tool }) => tool), body["tool_choice"], body["context_management"]]);

/** `undefined` when there is anything but text. */
function texts(content: unknown): string[] | undefined {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content) || !content.every((block: Json) => block["type"] === "text" && typeof block["text"] === "string")) return undefined;
  return content.map((block: { text: string }) => block.text);
}

/** Returns what the client adds of its own, for comparison with the real requests. */
export async function rehearseClaude(client: Pick<Run, "program" | "env" | "model" | "confinement">, real: NativeRequest, signal: AbortSignal): Promise<string> {
  const request = rehearsalRequest(real);
  const withSchema = request.output !== undefined;
  const sent = toSend(client.model, request);
  const expected = rehearsalAnswer(withSchema);
  const block = withSchema ? { type: "tool_use", id: "toolu_1", name: ANSWER_TOOL, input: {} } : { type: "text", text: "" };
  const delta = withSchema ? { type: "input_json_delta", partial_json: expected } : { type: "text_delta", text: expected };
  let constants = "";
  await rehearse("claude", {
    run: (url, stop) => ask({ ...client, token: "sk-ant-oat01-rehearsal", url, redact: redactor() }, request, stop),
    isModelCall: (path) => /^\/v1\/messages(\?|$)/.test(path), expected,
    problem(body) {
      constants = clientConstants(body);
      return requestProblem(body, sent);
    },
    answer: () => [
      { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: client.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: block }, { type: "content_block_delta", index: 0, delta }, { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: withSchema ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } }, { type: "message_stop" },
    ],
  }, signal);
  return constants;
}

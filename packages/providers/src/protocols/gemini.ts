// SPDX-License-Identifier: AGPL-3.0-only

// Google's own protocol, `streamGenerateContent`, as the Gemini API and Gemini on Google Cloud speak it. Plain requests:
// Google's SDK continues an answer by itself with further requests, takes keys, addresses and projects from the
// environment, and brings four dependencies (docs/research/2026-12-23-api-protocols.md).

import type { Usage } from "@keraia/schema";
import { Failure, type Redact, httpFailure, redactor } from "../failure.ts";
import { plainFetch } from "../http.ts";
import type { NativeRequest } from "../lower.ts";
import { capabilitiesOf } from "../models.ts";
import { parseJson } from "../schema.ts";
import { type Patience, type RawEvent, type StreamOptions, defineProvider, meaning, toolEvent, withOwnIds } from "../stream.ts";
import type { Effort, Finished, Message, ModelConfig, Provider } from "../types.ts";
import { eventData } from "./events.ts";

const OFFICIAL = "https://generativelanguage.googleapis.com/v1beta";
/** Google Cloud has no `store`, and refuses a request with a field that it does not know. */
const CLOUD = /(^|[.-])aiplatform\.([a-z0-9-]+\.)*googleapis\.com$/;
/** Google closes a stream after 20 minutes, and asks its clients not to give up on a silent one before that. */
const PATIENCE: Patience = { firstByteMs: 1_200_000, gapMs: 1_200_000 };

/** `key` is absent for endpoints that need none. */
export function gemini(config: ModelConfig, key: string | undefined, options: StreamOptions = {}): Provider {
  const redact = redactor(key);
  const { adaptive_thinking } = capabilitiesOf(config);
  const url = new URL(config.base_url ?? OFFICIAL);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/models/${encodeURIComponent(config.alias ?? config.model)}:streamGenerateContent`;
  url.searchParams.set("alt", "sse");
  const fixed = CLOUD.test(url.hostname) ? {} : { store: false };
  return defineProvider(config, async function* (request, signal, alive) {
    const sorted = (error: GoogleError | undefined, answer?: Response) => googleFailure(error, answer, redact, options.time?.now());
    const body = JSON.stringify({ ...contentBody(request, adaptive_thinking), ...fixed });
    try {
      const response = await plainFetch(key === undefined ? {} : { "x-goog-api-key": key }, request.maxOutput, alive)(url, { method: "POST", headers: { "content-type": "application/json", accept: "text/event-stream" }, body, signal });
      if (!response.ok) throw sorted(errorIn(await response.text()), response);
      yield* readContent(eventData(response.body ?? new ReadableStream()), sorted);
    } catch (error) {
      // The message of a foreign error can name a private address, so only its code is passed on.
      throw error instanceof Failure ? error : new Failure("transport", `no connection, or it broke${codeOf(error)}`);
    }
  }, { ...options, patience: { ...PATIENCE, ...options.patience }, secret: key });
}

const LEVELS: Partial<Record<Effort, string>> = { low: "LOW", medium: "MEDIUM", high: "HIGH", xhigh: "XHIGH" };

function contentBody({ system, messages, tools, toolChoice, output, maxOutput, effort, temperature }: NativeRequest, thinks: boolean): object {
  const thinkingLevel = effort && LEVELS[effort];
  if (effort && !thinkingLevel) throw new Failure("invalid_request", `Gemini has no effort ${effort}, only: ${Object.keys(LEVELS).join(", ")}`);
  return {
    contents: toContents(messages), ...(system !== "" && { systemInstruction: { parts: [{ text: system }] } }),
    ...(tools.length > 0 && {
      tools: [{ functionDeclarations: tools.map(({ name, description, parameters }) => ({ name, description, parametersJsonSchema: parameters })) }],
      toolConfig: { functionCallingConfig: typeof toolChoice === "object" ? { mode: "ANY", allowedFunctionNames: [toolChoice.name] } : { mode: toolChoice === "none" ? "NONE" : tools.some(({ strict }) => strict) ? "VALIDATED" : "AUTO" } },
    }),
    generationConfig: {
      maxOutputTokens: maxOutput, ...(temperature !== undefined && { temperature }),
      // The older of two spellings. The newer one, `responseFormat`, has another form at Google Cloud.
      ...(output && { responseMimeType: "application/json", responseJsonSchema: output.schema }),
      // A model that cannot think refuses every setting for it.
      ...((thinks || thinkingLevel) && { thinkingConfig: { ...(thinks && { includeThoughts: true }), ...(thinkingLevel && { thinkingLevel }) } }),
    },
  };
}

interface FunctionCall { id?: string; name?: string; args?: unknown; partialArgs?: unknown; willContinue?: boolean }
interface Part { text?: string; thought?: boolean; thoughtSignature?: string; functionCall?: FunctionCall; functionResponse?: object }
interface Content { role: "user" | "model"; parts: Part[] }

/** What Google documents for calls that its model did not make. Without a signature it refuses the whole history. */
const NOT_ITS_OWN = "skip_thought_signature_validator";

function toContents(messages: readonly Message[]): Content[] {
  const names = new Map<string, string>();
  return messages.flatMap((message): Content[] => {
    if (message.role === "user") return [{ role: "user", parts: [{ text: message.text }] }];
    if (message.role === "tool") {
      return [{ role: "user", parts: message.results.map(({ id, text, isError }) => {
        const name = names.get(id);
        if (name === undefined) throw new Failure("invalid_request", "the history holds the result of a call that is not in it");
        return { functionResponse: { id, name, response: isError ? { error: text } : { output: text } } };
      }) }];
    }
    const { text, toolCalls = [], native } = message;
    const parts: Part[] = native?.provider === "gemini" ? native.content as Part[] : [
      ...(text === "" ? [] : [{ text }]), ...toolCalls.map(({ id, name, arguments: args }, index) => ({ functionCall: { id, name, args }, ...(index === 0 && { thoughtSignature: NOT_ITS_OWN }) })),
    ];
    for (const { functionCall } of parts) if (functionCall?.id && functionCall.name) names.set(functionCall.id, functionCall.name);
    return parts.length === 0 ? [] : [{ role: "model", parts }];
  });
}

/** Google's list. What is missing here is an error: an answer that nobody can use, or a word that nobody has decided on. */
const FINISH: Readonly<Record<string, Finished>> = {
  STOP: "end", MAX_TOKENS: "length", CONTINUATION: "length",
  SAFETY: "refusal", RECITATION: "refusal", LANGUAGE: "refusal", BLOCKLIST: "refusal", PROHIBITED_CONTENT: "refusal", SPII: "refusal", ESCALATION: "refusal", MODEL_ARMOR: "refusal",
};

interface GoogleError { code?: unknown; message?: unknown; status?: unknown; details?: unknown }
type UsageMetadata = Partial<Record<"promptTokenCount" | "cachedContentTokenCount" | "toolUsePromptTokenCount" | "candidatesTokenCount" | "thoughtsTokenCount" | "totalTokenCount", unknown>>;
interface Candidate { content?: { parts?: Part[] }; finishReason?: string; finishMessage?: string; groundingMetadata?: object; urlContextMetadata?: object }
interface Chunk { candidates?: Candidate[]; promptFeedback?: { blockReason?: string }; usageMetadata?: UsageMetadata; modelVersion?: string; responseId?: string; error?: GoogleError }

async function* readContent(events: AsyncIterable<string>, sorted: (error: GoogleError) => Failure): AsyncGenerator<RawEvent> {
  let modelVersion: string | undefined;
  let responseId: string | undefined;
  let usageMetadata: UsageMetadata | undefined;
  let ending: Candidate | undefined;
  const parts: Part[] = [];
  const record = (more: object) => JSON.stringify({ responseId, modelVersion, ...more, usageMetadata });
  for await (const data of events) {
    const parsed = parseJson(data);
    if (!parsed.ok || !isObject(parsed.value)) throw new Failure("malformed_output", "an event of the stream is no JSON object", { raw: data });
    const chunk: Chunk = parsed.value;
    if (chunk.error) throw sorted(chunk.error);
    responseId ??= chunk.responseId;
    // Every new name is passed on: with two of them the model counts as unknown (stream.ts).
    if (chunk.modelVersion && chunk.modelVersion !== modelVersion) {
      modelVersion = chunk.modelVersion;
      yield { type: "response_meta", model: modelVersion, responseId };
    }
    if (chunk.usageMetadata) {
      usageMetadata = chunk.usageMetadata;
      yield { type: "usage", usage: toUsage(usageMetadata) };
    }
    const { promptFeedback, candidates: [candidate] = [] } = chunk;
    if (promptFeedback?.blockReason) throw new Failure("content_policy", `Google blocked the prompt: ${promptFeedback.blockReason}`, { raw: record({ promptFeedback }) });
    if (!candidate) continue;
    for (const field of ["groundingMetadata", "urlContextMetadata"] as const) {
      if (Object.keys(candidate[field] ?? {}).length > 0) throw new Failure("malformed_output", `the server used a tool of its own that nobody asked for: ${field}`, { raw: record({ candidates: [candidate] }) });
    }
    for (const part of candidate.content?.parts ?? []) {
      const { text, thought, thoughtSignature, functionCall } = part;
      if (functionCall ? functionCall.partialArgs !== undefined || functionCall.willContinue : typeof (text ?? (thoughtSignature && "")) !== "string") {
        throw new Failure("malformed_output", `the server sent something that nobody asked for: ${Object.keys(functionCall ?? part).join(", ")}`, { raw: record({ candidates: [candidate] }) });
      }
      if (text) yield { type: thought ? "reasoning_delta" : "text_delta", text };
      add(parts, part);
    }
    if (candidate.finishReason) {
      ending = candidate;
      break; // whether or not the connection is closed
    }
  }
  if (!ending?.finishReason) throw new Failure("transport", "the stream ended before the response was complete");
  const { finishReason, finishMessage } = ending;
  const raw = record({ candidates: [{ content: { role: "model", parts }, finishReason, ...(finishMessage && { finishMessage }) }] });
  const calls = callsOf(parts);
  const reason = finishReason === "STOP" && calls.length > 0 ? "tool_use" : meaning(FINISH, finishReason);
  if (!reason) throw new Failure("malformed_output", `no usable answer, finish reason ${JSON.stringify(finishReason)}${finishMessage ? `: ${finishMessage}` : ""}`, { raw });
  if (calls.some(({ name }) => !name)) throw new Failure("malformed_output", "a tool call has no name", { raw });
  for (const { id, name = "", args = {} } of calls) yield toolEvent({ id, name, json: JSON.stringify(args) }, reason);
  yield { type: "stop", reason, raw, native: { provider: "gemini", content: contentAgain(parts).content } };
}

/** Joins the pieces of a text. A part with a signature stays as it is: Google checks it against the text it came with. */
function add(parts: Part[], part: Part): void {
  const last = parts.at(-1);
  if (part.functionCall || part.thoughtSignature) return void parts.push(part);
  if (last?.text === undefined || last.thoughtSignature || !last.thought !== !part.thought) return void (part.text && parts.push(part));
  parts[parts.length - 1] = { ...last, text: last.text + part.text };
}

const callsOf = (parts: readonly Part[]) => withOwnIds(parts.flatMap(({ functionCall }) => (functionCall ? [{ ...functionCall, id: functionCall.id ?? "" }] : [])));

/** The parts of an answer as the next request gives them back, with the IDs that its calls have here. */
export function contentAgain(parts: readonly Part[]): { content: Part[]; ids: string[] } {
  const calls = callsOf(parts);
  let next = 0;
  return { content: parts.map((part) => (part.functionCall ? { ...part, functionCall: calls[next++]! } : part)), ids: calls.map(({ id }) => id) };
}

/** The prompt holds the cached tokens, but not what a tool of the server read. Of the answer the thoughts are counted apart. What is missing stays missing (stream.ts). */
function toUsage({ promptTokenCount, cachedContentTokenCount, toolUsePromptTokenCount, candidatesTokenCount, thoughtsTokenCount, totalTokenCount }: UsageMetadata): Usage {
  const sum = (...counts: unknown[]) => { const known = counts.filter((count) => typeof count === "number"); return known.length === 0 ? Number.NaN : known.reduce((a, b) => a + b); };
  const prompt = sum(promptTokenCount) + sum(toolUsePromptTokenCount, 0);
  const cacheRead = sum(cachedContentTokenCount, 0);
  const written = [sum(candidatesTokenCount, thoughtsTokenCount), sum(totalTokenCount) - prompt].filter((count) => !Number.isNaN(count));
  return { input: Math.max(0, prompt - cacheRead), output: written.length === 0 ? Number.NaN : Math.max(...written), cacheRead, cacheWrite: 0 };
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The error in the body of a response, which some addresses wrap into a list. */
function errorIn(body: string): GoogleError | undefined {
  const parsed = parseJson(body);
  const value = parsed.ok && Array.isArray(parsed.value) ? parsed.value[0] as unknown : parsed.ok ? parsed.value : undefined;
  return isObject(value) && isObject(value["error"]) ? value["error"] : undefined;
}

/** An error in the middle of an answer has its number inside. */
function googleFailure(error: GoogleError | undefined, response: Response | undefined, redact: Redact, now: number | undefined): Failure {
  const details = (Array.isArray(error?.details) ? error.details : []).filter(isObject);
  const reasons = [...details.map(({ reason }) => reason), error?.status].filter((reason) => typeof reason === "string");
  const status = response?.status ?? (typeof error?.code === "number" ? error.code : undefined);
  const message = typeof error?.message === "string" ? error.message : "the server gives no reason";
  // Google answers 400 to a key that it does not know.
  if (reasons.includes("API_KEY_INVALID")) return new Failure("auth", redact(`HTTP ${status} API_KEY_INVALID: ${message}`), { ...(status !== undefined && { status }) });
  const wait = details.map(({ retryDelay }) => /^(\d+(\.\d+)?)s$/.exec(String(retryDelay))?.[1]).find((seconds) => seconds !== undefined);
  return httpFailure(status, reasons, message, redact, { get: (name) => (name === "retry-after" && wait !== undefined ? wait : response?.headers.get(name) ?? null) }, now);
}

function codeOf(error: unknown): string {
  for (let cause = error; cause instanceof Error; cause = cause.cause) if ("code" in cause && typeof cause.code === "string") return ` (${cause.code})`;
  return "";
}

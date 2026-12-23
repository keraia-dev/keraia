// SPDX-License-Identifier: AGPL-3.0-only

// A server on this machine that takes requests as Google documents them and refuses the rest. On 2026-12-23 the real
// server of the Gemini API took every field and word that gemini.ts writes: it checks them before it asks for a key. What
// it answers with a key, and all of Google Cloud, no live request has confirmed. The names of the fields are those of Google's own machine-readable descriptions of its two servers, of
// 2026-12-23: generativelanguage.googleapis.com (v1beta, revision 20261222) and aiplatform.googleapis.com (v1, revision
// 20261218). The rules for a history are those of https://aistudio.google.com/docs/thought-signatures.md?generate-content=true

import { type Answer, type Seen, type SseEvent, json, serve, sse } from "../support/server.ts";

const COMMON = {
  request: ["contents", "systemInstruction", "tools", "toolConfig", "generationConfig", "safetySettings", "cachedContent", "labels", "continuationToken"],
  generationConfig: ["maxOutputTokens", "temperature", "topP", "topK", "responseMimeType", "responseJsonSchema", "thinkingConfig", "stopSequences", "candidateCount", "seed", "responseLogprobs", "logprobs"],
  thinkingConfig: ["includeThoughts", "thinkingBudget", "thinkingLevel"],
  part: ["text", "thought", "thoughtSignature", "functionCall", "functionResponse"],
  functionCall: ["id", "name", "args"], functionResponse: ["id", "name", "response"],
  declaration: ["name", "description", "parameters", "parametersJsonSchema"], calling: ["mode", "allowedFunctionNames"],
};
const REQUEST = { studio: [...COMMON.request, "store", "serviceTier", "cacheControl"], cloud: [...COMMON.request, "outputConfig", "modelArmorConfig"] };

/** Every way to end that the two descriptions list. */
export const FINISH_REASONS = [
  "FINISH_REASON_UNSPECIFIED", "STOP", "MAX_TOKENS", "SAFETY", "RECITATION", "LANGUAGE", "OTHER", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "MALFORMED_FUNCTION_CALL", "MODEL_ARMOR", "IMAGE_SAFETY", "IMAGE_PROHIBITED_CONTENT",
  "IMAGE_OTHER", "NO_IMAGE", "IMAGE_RECITATION", "UNEXPECTED_TOOL_CALL", "TOO_MANY_TOOL_CALLS", "MISSING_THOUGHT_SIGNATURE", "MALFORMED_RESPONSE", "ESCALATION", "PUP_LIMITED_DISABLED", "CONTINUATION",
];
const LEVELS = ["MINIMAL", "LOW", "MEDIUM", "HIGH", "XHIGH"];

type Json = Record<string, any>;

function problem({ path, headers, body }: Seen, server: "studio" | "cloud"): string | undefined {
  const problems: string[] = [];
  const known = (where: string, value: Json | undefined, names: readonly string[]) => { for (const name of Object.keys(value ?? {})) if (!names.includes(name)) problems.push(`Unknown name "${name}" at '${where}': Cannot find field.`); };
  if (!/\/models\/[^/?]+:streamGenerateContent\?alt=sse$/.test(path)) problems.push(`no such method: ${path}`);
  if (headers["x-goog-api-key"] === undefined) problems.push("no key");
  known("request", body, REQUEST[server]);
  const { contents = [], generationConfig = {}, tools = [], toolConfig } = body as Json;
  known("generation_config", generationConfig, COMMON.generationConfig);
  known("thinking_config", generationConfig.thinkingConfig, COMMON.thinkingConfig);
  const { thinkingLevel } = generationConfig.thinkingConfig ?? {};
  if (thinkingLevel !== undefined && !LEVELS.includes(thinkingLevel)) problems.push(`Invalid value at 'thinking_level': "${thinkingLevel}"`);
  if (generationConfig.responseJsonSchema !== undefined && generationConfig.responseMimeType !== "application/json") problems.push("a schema needs application/json");
  for (const { functionDeclarations = [], ...others } of tools as Json[]) {
    if (Object.keys(others).length > 0) problems.push(`a tool of the server: ${Object.keys(others).join()}`);
    for (const declaration of functionDeclarations) {
      known("function_declarations", declaration, COMMON.declaration);
      if (declaration.parametersJsonSchema?.type !== "object") problems.push("parameters must be an object");
    }
  }
  known("function_calling_config", toolConfig?.functionCallingConfig, COMMON.calling);

  if (contents.length === 0) problems.push("contents is not specified");
  let open: Json[] = [];
  for (const { role, parts, ...others } of contents as Json[]) {
    known("content", others, []);
    if (!Array.isArray(parts) || parts.length === 0) { problems.push("contents.parts must not be empty."); continue; }
    for (const part of parts) {
      known("part", part, COMMON.part);
      known("function_call", part.functionCall, COMMON.functionCall);
      known("function_response", part.functionResponse, COMMON.functionResponse);
    }
    const calls = parts.flatMap(({ functionCall }: Json) => functionCall ?? []);
    const results = parts.flatMap(({ functionResponse }: Json) => functionResponse ?? []);
    if (role === "model") {
      if (calls.length > 0 && !parts.find(({ functionCall }: Json) => functionCall).thoughtSignature) problems.push(`Function call ${calls[0].name} is missing a thought_signature`);
      open = calls;
    } else {
      if (results.length !== open.length || results.some(({ id, name }: Json, at: number) => id !== open[at]!["id"] || name !== open[at]!["name"])) problems.push("the function response parts must match the function call parts");
      if (results.some(({ response }: Json) => typeof response !== "object" || response === null)) problems.push("a response must be an object");
      open = [];
    }
  }
  return problems.length > 0 ? problems.join("\n") : undefined;
}

/** `server` takes only what Google documents, and gives `answers` to it one after the other. */
export function google(answers: readonly Answer[], server: "studio" | "cloud" = "studio") {
  return serve(...answers.map((answer): Answer => (response, seen) => {
    const message = problem(seen, server);
    (message === undefined ? answer : json(400, { error: { code: 400, message, status: "INVALID_ARGUMENT" } }))(response, seen);
  }));
}

/** One event of an answer, in the form of the examples in https://aistudio.google.com/docs/streaming.md?generate-content=true */
export const chunk = (parts: readonly object[] | undefined, more: Json = {}, { model = "gemini-helium", ...top }: Json = {}): SseEvent => ({
  candidates: [{ ...(parts && { content: { role: "model", parts } }), index: 0, ...more }], modelVersion: model, responseId: "r-1", ...top,
});
export const usageMetadata = { promptTokenCount: 100, cachedContentTokenCount: 60, candidatesTokenCount: 7, thoughtsTokenCount: 30, totalTokenCount: 137 };
export const stop = (parts?: readonly object[], finishReason = "STOP", top: Json = { usageMetadata }): SseEvent => chunk(parts, { finishReason }, top);
export const says = (...events: SseEvent[]): Answer => sse(events);

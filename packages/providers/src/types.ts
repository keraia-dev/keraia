// SPDX-License-Identifier: AGPL-3.0-only

// What the host and the roles see of a model, whatever protocol it speaks (spec 7.6).

import type { Capabilities, ModelError, ProjectConfig, Usage } from "@keraia/schema";

export type ModelConfig = ProjectConfig["models"][string];
export type ProviderId = ModelConfig["provider"];
/** A JSON Schema as plain data. TypeBox schemas are such objects. */
export type JsonSchema = Record<string, unknown>;
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface ToolSpec {
  name: string;
  description: string;
  parameters: JsonSchema;
}

export interface ToolCall {
  id: string;
  name: string;
  /** Parsed from complete JSON, not checked against the schema of the tool: that is the gate's work. */
  arguments: unknown;
}

/** A call the model began but that must not run. The next request still has to answer its `id`. */
export interface DiscardedCall {
  id: string;
  name: string;
  reason: "truncated" | "refused" | "invalid_json";
}

export interface ToolResult {
  id: string;
  text: string;
  isError?: boolean;
}

/** The turn as its provider wrote it, reasoning blocks and signatures included. Only arguments that are not JSON become `{}`. */
export interface NativeTurn {
  provider: ProviderId;
  content: unknown;
}

export type Message =
  | {
    role: "user"; text: string;
    /** Words of the kernel. May be handed over behind the results in front of it. */
    aside?: true;
  }
  | { role: "assistant"; text: string; toolCalls?: readonly ToolCall[]; native?: NativeTurn }
  /** All results of one turn together. */
  | { role: "tool"; results: readonly ToolResult[] };

export interface ModelRequest {
  system: string;
  messages: readonly Message[];
  tools?: readonly ToolSpec[];
  /** `none` keeps the tools in the request, for the cache, but forbids calls. */
  toolChoice?: "auto" | "none";
  /** The whole answer must be one JSON object of this shape; it arrives as text. Not together with `tools`. */
  output?: { name: string; schema: JsonSchema };
  maxOutput?: number;
  effort?: Effort;
  /** Sent only to models with `sampling_params`. */
  temperature?: number;
  /** Stable ID of the conversation. Without it nothing is written to a prompt cache. */
  cacheKey?: string;
}

/** Plain data, safe to log: it holds no key, no header and no address. */
export interface ProviderFailure {
  kind: ModelError;
  detail: string;
  status?: number;
  retryAfterMs?: number;
  retryable: boolean;
}

/** `model` and `family` are `unknown` when the response does not name the model that answered. */
export interface ResponseMeta {
  type: "response_meta";
  model: string;
  family: string;
  familyDeclared?: true;
  responseId?: string;
}

export type Finished = "end" | "tool_use" | "length" | "refusal";

/** `unasked`: requests a client has sent by itself, counted when it was ended, or since the last answer. */
export type StopEvent =
  /** `raw` is the response of the provider as JSON text, for the ledger. */
  | { type: "stop"; reason: Finished; raw: string; native?: NativeTurn; unasked?: number }
  | { type: "stop"; reason: "error"; error: ProviderFailure; raw?: string; unasked?: number };

export type StreamEvent =
  | ResponseMeta
  | { type: "text_delta"; text: string }
  | { type: "reasoning_delta"; text: string }
  /** Sent only when the response is complete and ended in order to call tools. */
  | { type: "tool_call"; call: ToolCall }
  | { type: "tool_call_discarded"; call: DiscardedCall }
  /** Totals so far, not increments: the last one counts. */
  | { type: "usage"; usage: Usage }
  | StopEvent;

export interface Provider {
  readonly id: ProviderId;
  /** The configured model. What answered is in `response_meta`. */
  readonly model: string;
  /** What the name of the configured model shows, or else the configuration says; `unknown` if neither does. */
  readonly family: string;
  readonly capabilities: Required<Capabilities>;
  /** One attempt. It never throws and ends with exactly one `stop`. */
  stream(request: ModelRequest, signal?: AbortSignal): AsyncGenerator<StreamEvent, void, undefined>;
}

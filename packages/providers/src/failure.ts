// SPDX-License-Identifier: AGPL-3.0-only

// Failures as data, and the rule that no key leaves this package in one.

import type { ModelError } from "@keraia/schema";
import type { ProviderFailure } from "./types.ts";

const MAX_DETAIL = 300;
/** What providers print of a key when they mask it, and what a proxy may echo of a header. */
const KEY_LIKE = /\b(sk|pk|key|rk)-[\w*.\-…]{4,}|\bBearer\s+\S+/gi;

export type Redact = (text: string) => string;

/** Shorter values are found in ordinary words. */
const SHORTEST = 4;

/** Removes the given values from a text that somebody else wrote: as they are, percent-encoded, and in base64, which is how they travel in a header. */
export function hider(...values: (string | undefined)[]): Redact {
  const known = values.filter((value) => value !== undefined && value.length >= SHORTEST) as string[];
  const forms = [...new Set(known.flatMap((value) => [value, encodeURIComponent(value), ...inBase64(value)]))].sort((a, b) => b.length - a.length);
  return (text) => forms.reduce((clean, form) => clean.replaceAll(form, "[redacted]"), text);
}

/** What stays the same of a value in base64, whatever stands before and after it. */
const inBase64 = (value: string): string[] => [0, 1, 2].flatMap((before) => {
  const bytes = Buffer.concat([Buffer.alloc(before), Buffer.from(value)]);
  const same = bytes.toString("base64").slice(Math.ceil((before * 8) / 6), Math.floor((bytes.length * 8) / 6));
  return same.length < 2 * SHORTEST ? [] : [same, same.replaceAll("+", "-").replaceAll("/", "_")];
});

/** For messages of errors: also removes whatever looks like a key. */
export function redactor(...values: (string | undefined)[]): Redact {
  const hide = hider(...values);
  return (text) => hide(text).replace(KEY_LIKE, "[redacted]");
}

/** What of an address is private, apart from the host: that of a vendor is no secret, and an error names no other. */
export function privateParts(address: string | undefined): string[] {
  const url = address === undefined ? null : URL.parse(address);
  if (!url || !address) return [];
  const [username, password] = [decoded(url.username), decoded(url.password)];
  return [address, `${username}:${password}`.replace(/^:$/, ""), username, password, ...url.searchParams.values()];
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

const RETRYABLE: ReadonlySet<ModelError> = new Set(["rate_limited", "server_error", "transport", "timeout"]);

/** Thrown inside the package only; callers get the plain `failure`. */
export class Failure extends Error {
  readonly failure: ProviderFailure;
  /** The response that made no sense, for the ledger. */
  readonly raw: string | undefined;

  constructor(kind: ModelError, detail: string, more: { status?: number; retryAfterMs?: number; retryable?: boolean; raw?: string } = {}) {
    super(`${kind}: ${detail}`);
    this.name = "Failure";
    const text = detail.length > MAX_DETAIL ? `${detail.slice(0, MAX_DETAIL)}…` : detail;
    this.failure = {
      kind, detail: text, retryable: RETRYABLE.has(kind) && more.retryable !== false,
      ...(more.status !== undefined && { status: more.status }), ...(more.retryAfterMs !== undefined && { retryAfterMs: more.retryAfterMs }),
    };
    this.raw = more.raw;
  }
}

/** A mistake in the configuration, found before anything is sent. The message may name a variable; `setting` never does. */
export class ProviderConfigError extends Error {
  override readonly name = "ProviderConfigError";
  /** The key of the model in keraia.toml that has to change, or that names a variable without a usable value. */
  readonly setting: "service" | "provider" | "alias" | "base_url" | "api_key_env";

  constructor(message: string, setting: ProviderConfigError["setting"] = "provider") {
    super(message);
    this.setting = setting;
  }
}

/** Visible ASCII without quotes and backslashes, so that it survives JSON unchanged and can be found again in a response. */
const KEY = /^[!#-[\]-~]{8,}$/;

export function readKey(env: Record<string, string | undefined>, name: string): string {
  const key = env[name];
  if (key === undefined || key === "") throw new ProviderConfigError(`the environment variable ${name} is not set`, "api_key_env");
  if (!KEY.test(key)) throw new ProviderConfigError(`the environment variable ${name} does not hold a usable key; leave api_key_env out for an endpoint that needs none`, "api_key_env");
  return key;
}

/** Money or a plan ran out: waiting a few seconds does not help. */
const QUOTA = /^(billing_error|insufficient_quota|credit_balance_exhausted|usage_limit_reached|enforced_spend_limit_reached|(organization|project|api_key)_spend_limit_exceeded|organization_usage_limit_exceeded)$/;
const POLICY = /^(content_policy_violation|content_filter|misalignment_policy_violation)$/;

function kindOf(status: number | undefined, codes: readonly string[]): ModelError {
  if (codes.some((code) => QUOTA.test(code)) || status === 402) return "quota";
  if (codes.some((code) => POLICY.test(code))) return "content_policy";
  // An error inside a stream has no status, only a type.
  if (status === 429 || (status === undefined && codes.includes("rate_limit_error"))) return "rate_limited";
  if (status === 401 || status === 403 || codes.includes("authentication_error") || codes.includes("permission_error")) return "auth";
  if (status === 408 || codes.includes("timeout_error")) return "timeout";
  if ((status !== undefined && status >= 500) || codes.some((code) => /^(api_error|overloaded_error|server_error|service_unavailable_error)$/.test(code))) return "server_error";
  if (status !== undefined || codes.includes("invalid_request_error")) return "invalid_request";
  return "server_error";
}

export function httpFailure(status: number | undefined, codes: readonly string[], message: string, redact: Redact, headers?: { get(name: string): string | null }, now?: number): Failure {
  const retryAfterMs = headers && retryAfter(headers, now);
  return new Failure(kindOf(status, codes), redact(`${status === undefined ? "error in the stream" : `HTTP ${status}`}${codes[0] ? ` ${codes[0]}` : ""}: ${message}`), {
    ...(status !== undefined && { status }), ...(retryAfterMs !== undefined && { retryAfterMs }), retryable: headers?.get("x-should-retry") !== "false",
  });
}

export function retryAfter(headers: { get(name: string): string | null }, now = Date.now()): number | undefined {
  const whole = (ms: number) => Math.min(Math.ceil(ms), Number.MAX_SAFE_INTEGER);
  const milliseconds = headers.get("retry-after-ms");
  if (milliseconds !== null && /^\d+(\.\d+)?$/.test(milliseconds)) return whole(Number(milliseconds));
  const value = headers.get("retry-after");
  if (value === null) return undefined;
  if (/^\d+(\.\d+)?$/.test(value)) return whole(Number(value) * 1000);
  // Without a time of day it is no date of HTTP, though `Date.parse` makes one of nearly everything.
  const date = /\d{2}:\d{2}:\d{2}/.test(value) ? Date.parse(value) : Number.NaN;
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

type ErrorClass = abstract new (...args: never[]) => Error;
interface Sdk { APIError: ErrorClass; APIUserAbortError: ErrorClass; APIConnectionError: ErrorClass; APIConnectionTimeoutError: ErrorClass }

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
const isStatus = (value: unknown): value is number => typeof value === "number" && value >= 400 && value < 600;

/** Both official SDKs come from one generator and share the shape of their errors. */
export function sdkFailure(error: unknown, sdk: Sdk, redact: Redact, now?: number): Failure {
  if (error instanceof Failure) return error;
  if (error instanceof sdk.APIUserAbortError) return new Failure("aborted", "cancelled");
  if (error instanceof sdk.APIConnectionTimeoutError) return new Failure("timeout", "the provider did not answer in time");
  // The message can name the address of a private endpoint, so only the error code is passed on.
  if (error instanceof sdk.APIConnectionError) return new Failure("transport", `no connection${causeCode(error)}`);
  if (error instanceof sdk.APIError) {
    const { status, headers, error: body, message } = error as Error & { status?: number; headers?: Headers; error?: { type?: unknown; code?: unknown; message?: unknown; error?: { type?: unknown; code?: unknown; message?: unknown; details?: { error_code?: unknown } } } };
    const inner = body?.error;
    const codes = [inner?.details?.error_code, inner?.code, inner?.type, body?.code, body?.type].flatMap((code) => text(code) ?? []).filter((code) => code !== "error");
    // OpenRouter and llama.cpp put the HTTP status into an error that comes after a 200.
    return httpFailure(status ?? [inner?.code, body?.code].find(isStatus), codes, text(inner?.message) ?? text(body?.message) ?? message, redact, headers, now);
  }
  return new Failure("transport", redact(`the response stream broke${causeCode(error)}`));
}

function causeCode(error: unknown): string {
  for (let cause: unknown = error; cause instanceof Error; cause = cause.cause) {
    const code = (cause as { code?: unknown }).code;
    if (typeof code === "string") return ` (${code})`;
  }
  return "";
}

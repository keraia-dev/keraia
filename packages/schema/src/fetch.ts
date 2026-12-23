// SPDX-License-Identifier: AGPL-3.0-only

import { type Static, Type } from "@sinclair/typebox";
import { BlobRef, Count, OneOf, RegistryName, Sha256, Strict, Text, Timestamp } from "./primitives.ts";

/** Why the kernel could not find out what the server would have said. */
export const FetchReason = OneOf(
  "offline", "timeout", "aborted", "dns", "connection", "truncated",
  "rate_limited", "server_error", "http_status",
  "too_large", "too_many_redirects", "content_type", "content_encoding",
  "blocked_url", "blocked_address",
);
export type FetchReason = Static<typeof FetchReason>;

const common = {
  method: Type.Literal("GET"),
  /** Sanitized: private parameters are gone and a configured private endpoint is masked. */
  url: Text,
  accept: Type.Optional(Text),
  /** When the bytes were received. For a cached answer this is the time of the original request. */
  at: Timestamp,
  /** One entry per redirect followed: the status received and the sanitized target. */
  redirects: Type.Array(Strict({ status: Count, url: Text })),
  cached: Type.Boolean(),
};

const answered = {
  ...common,
  status: Count,
  contentType: Type.Optional(Text),
  sha256: Sha256,
  bytes: Count,
  /** Absent when the terms of the service forbid keeping the response; the hash stays. */
  body: Type.Optional(BlobRef),
};

/**
 * What the kernel recorded about one GET. `not_found` is an answer (404 or 410) and may support
 * a `fail`; `undetermined` is the absence of an answer and can only support `inconclusive`.
 */
export const FetchRecord = Type.Union([
  Strict({ ...answered, outcome: Type.Literal("ok") }),
  Strict({ ...answered, outcome: Type.Literal("not_found") }),
  Strict({ ...common, outcome: Type.Literal("undetermined"), reason: FetchReason, status: Type.Optional(Count) }),
]);
export type FetchRecord = Static<typeof FetchRecord>;

/** A response together with the registry that was asked: `verify` derives statuses from these. */
export const RegistryResponse = Strict({ registry: RegistryName, fetch: FetchRecord });
export type RegistryResponse = Static<typeof RegistryResponse>;

// SPDX-License-Identifier: AGPL-3.0-only

import { createHmac } from "node:crypto";
import { type CommandId, jcs } from "@keraia/kernel/core";
import { type CommandOperation, OPERATIONS } from "../contract/index.ts";

/**
 * Two requests are the same command exactly if this is equal: method, path and parsed body, without the headers and
 * without the way the JSON was written. Keyed, because the ledger is published and a short body could be guessed from
 * a plain hash.
 */
export function fingerprint(secret: Uint8Array, operation: CommandOperation, params: object, body: unknown): CommandId["fingerprint"] {
  const { method, path } = OPERATIONS.get(operation)!;
  return keyed(secret, jcs([method, path, params, body]));
}

/** For commands the server gives itself. Differs from every fingerprint of a request, which begins with `[`. */
export const internalFingerprint = (secret: Uint8Array, key: string): CommandId["fingerprint"] => keyed(secret, `internal:${key}`);

const keyed = (secret: Uint8Array, text: string): CommandId["fingerprint"] => `hmac-sha256:${createHmac("sha256", secret).update(text).digest("hex")}`;

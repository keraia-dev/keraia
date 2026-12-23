// SPDX-License-Identifier: AGPL-3.0-only

import { createHash } from "node:crypto";
import type { Sha256 } from "@keraia/schema";
import { jcs } from "./jcs.ts";

/** Strings are hashed as UTF-8. */
export const sha256 = (data: string | Uint8Array): Sha256 => `sha256:${createHash("sha256").update(data).digest("hex")}`;

export const hashJson = (value: unknown): Sha256 => sha256(jcs(value));

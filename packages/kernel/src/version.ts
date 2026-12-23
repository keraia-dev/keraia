// SPDX-License-Identifier: AGPL-3.0-only

import type { Actor } from "@keraia/schema";

/** Kept equal to package.json by a test; a constant, so bundling needs no JSON import. */
export const KERNEL_VERSION = "0.1.0";

export const KERNEL_ACTOR: Actor = Object.freeze({ kind: "kernel", version: KERNEL_VERSION });

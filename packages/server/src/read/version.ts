// SPDX-License-Identifier: AGPL-3.0-only

import { hashJson } from "@keraia/kernel/core";
import { ALGORITHMS, REQUIRED_CHECKS } from "@keraia/kernel/document";
import type { ProjectionVersion } from "../contract/index.ts";
import { REPLACED, STATUS_GLYPHS, STATUS_WORDS } from "../text.ts";

/** Raise it when an answer of this folder changes for the same ledger: a field, an order, a rule for the queue. */
const READ_MODEL = 1;

/**
 * Names the rules by which labels, checks and the render model are computed (README 4.4). It stands in `hello`, `Health`,
 * every `ETag` and every `basis`. Every rule has a version of its own in the kernel, so a changed one changes this.
 */
export const PROJECTION: ProjectionVersion = `read@${READ_MODEL}-${hashJson({ algorithms: ALGORITHMS, required: REQUIRED_CHECKS, text: [REPLACED, STATUS_GLYPHS, STATUS_WORDS] }).slice(7, 23)}`;

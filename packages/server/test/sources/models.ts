// SPDX-License-Identifier: AGPL-3.0-only

import type { FauxTurn } from "@keraia/providers";

export { scriptedModels } from "../support/models.ts";
export const answer = (value: object): FauxTurn => ({ steps: [{ text: JSON.stringify(value) }] });

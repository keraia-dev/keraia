// SPDX-License-Identifier: AGPL-3.0-only

import { documentVectors } from "./document.ts";
import type { Files } from "./files.ts";
import { recordVectors } from "./records.ts";
import { registryVectors } from "./registries.ts";
import { canReadConstants, tables } from "./tables.ts";
import { textVectors } from "./text.ts";

export { canReadConstants };

/** Everything in `conformance/` that a program writes. */
export const conformance = async (): Promise<Files> => new Map([...(await tables()), ...textVectors(), ...recordVectors(), ...registryVectors(), ...documentVectors()]);

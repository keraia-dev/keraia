// SPDX-License-Identifier: AGPL-3.0-only

import { claimOperations } from "./claims.ts";
import { documentOperations } from "./document.ts";
import type { Operation } from "./harness.ts";
import { labelOperations } from "./labels.ts";
import { ledgerOperations } from "./ledger.ts";
import { registryOperations } from "./registry.ts";

/** Everything the model and the kernel are both asked. */
export const operations: readonly Operation[] = [...ledgerOperations, ...documentOperations, ...claimOperations, ...labelOperations, ...registryOperations];

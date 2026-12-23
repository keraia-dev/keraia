// SPDX-License-Identifier: AGPL-3.0-only

import { Ledger, systemRuntime } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import { hostOf } from "../../src/start/host.ts";

/** What the launcher does when the person agrees. */
export const recover = (root: string): void => { Ledger.recover(projectPaths(root).ledger, { runtime: { ...systemRuntime, host: hostOf("keraia") } }).close(); };

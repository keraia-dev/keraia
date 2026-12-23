// SPDX-License-Identifier: AGPL-3.0-only

// What `keraia init` and the tools of the kernel need of START: who and where they are, and the record of this machine.
// Nothing here leads to the rest of the server, because `keraia-kernel` promises to have none of it (CB18 in packages/cli/LAWS.md).

export { accountName } from "./account.ts";
export { SERVER_PROGRAM, hostOf } from "./host.ts";
export { enclosingProject, unsafeEntries } from "./layout.ts";
export { isNoted, noteLedger } from "./noted.ts";

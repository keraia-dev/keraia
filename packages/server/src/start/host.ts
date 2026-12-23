// SPDX-License-Identifier: AGPL-3.0-only

import { type Host, sha256, systemHost } from "@keraia/kernel/core";
import { startOf, systemText } from "./darwin.ts";

/** What a server calls itself in the lock. The launcher waits for an owner with this name, and leaves every other one alone. */
export const SERVER_PROGRAM = "keraia serve";

/** This process and this machine for the lock. All programs that open ledgers need the same one, or they take each other for strangers. */
export function hostOf(program: string): Host {
  const host = systemHost(program);
  if (process.platform !== "darwin") return host;
  return { ...host, id: sha256(`keraia:host:${systemText("kern.uuid")}`), boot: systemText("kern.bootsessionuuid"), startOf };
}

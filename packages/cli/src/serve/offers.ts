// SPDX-License-Identifier: AGPL-3.0-only

// The command that solves a problem, for clients that know none of the codes (docs/api/README.md 3.1).

import { type Reaching, hashOfSettings } from "@keraia/server/start";
import { type ServeArguments, portArguments } from "./arguments.ts";

export interface Offer { readonly run: readonly string[]; readonly effect: string; readonly isLauncher: boolean }
export interface Problem { readonly code: string; readonly message: string; readonly details: Readonly<Record<string, unknown>> }

const recover = (...options: string[]): string[] => ["keraia-kernel", "ledger", "recover", ...options];

/** `run` has names of programs, options, hashes and cursors, never a text from the project. */
export function offerFor({ code, details }: Problem, options: ServeArguments): Offer | undefined {
  const again = (...more: string[]) => ["keraia", "serve", "--detach", ...portArguments(options), ...more];
  switch (code) {
    case "server_unresponsive":
      return { run: ["keraia", "stop"], effect: "Ends the server. Work that is open is recorded as interrupted at the next start.", isLauncher: false };
    case "project_not_trusted":
      return { run: again("--trust", hashOfSettings(details["settings"] as Reaching[])), effect: "Allows exactly these settings for this folder, on this machine.", isLauncher: true };
    case "ledger_not_accepted":
      return {
        run: again("--accept-ledger", String(details["last"])), isLauncher: true,
        effect: details["origin"] === "restored" ? "Goes on from this event. Clients that have seen later ones start anew." : "Everything up to this event counts as received: nobody at this machine vouches for it.",
      };
    case "ledger_torn":
      return { run: recover(), effect: "Removes the incomplete end and records its length and hash.", isLauncher: false };
    case "ledger_truncated":
      return { run: recover("--accept-lost-events"), effect: "Accepts that the events between the two numbers are lost, and records who has accepted it.", isLauncher: false };
    case "ledger_head_mismatch":
      if (details["head"] !== "missing" && details["head"] !== "damaged") return undefined;
      return { run: recover("--accept-unproven-end"), effect: "Accepts that nothing proves the end of the ledger, and records who has accepted it.", isLauncher: false };
    default:
      return undefined;
  }
}

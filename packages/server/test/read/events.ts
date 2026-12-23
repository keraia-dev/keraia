// SPDX-License-Identifier: AGPL-3.0-only

// Events that the tests of this folder write by hand.

import type { ClaimRef, EventData, Handle, NewEvent, RegistryResponse, Sha256, SourceId } from "@keraia/schema";
import { KERNEL, PERSON } from "../../../kernel/test/document/support/desk.ts";
import type { Desk } from "./support.ts";

export { KERNEL, PERSON };

export function claimOf(desk: Desk, handle: Handle): ClaimRef {
  const { claim, version } = desk.view.claim(handle)!.current;
  return { claim, version };
}

const AT = "2026-12-03T10:00:00.000Z";
const ZEROS = `sha256:${"0".repeat(64)}` as Sha256;

/** What a registry said when it was asked. A reason means that it said nothing. */
export const answerOf = (registry: RegistryResponse["registry"], silent?: "server_error" | "timeout"): RegistryResponse => ({
  registry,
  fetch: { method: "GET", url: `https://registry.example/${registry}`, at: AT, redirects: [], cached: false, ...(silent ? { outcome: "undetermined", reason: silent, ...(silent === "server_error" && { status: 503 }) } : { outcome: "ok", status: 200, sha256: ZEROS, bytes: 2 }) } as RegistryResponse["fetch"],
});

/** A result of D-RETRACT about a work. */
export function retractionCheck(desk: Desk, source: SourceId, { responses = [answerOf("crossref"), answerOf("openalex")], flags = [], ...verdict }: { responses?: RegistryResponse[]; flags?: EventData<"check.recorded">["flags"]; reason?: string; reinstated?: true } = {}): NewEvent {
  const outcome = verdict.reason === undefined ? { verdict: "pass", ...(verdict.reinstated && { reinstated: true }) } : { verdict: ["retracted", "withdrawn"].includes(verdict.reason) ? "fail" : "inconclusive", reason: verdict.reason };
  return { type: "check.recorded", actor: KERNEL, session: desk.session, data: { check: desk.id(), code: "D-RETRACT", algorithm: "D-RETRACT@1", target: { source }, inputs: [], responses, flags, ...outcome } } as NewEvent;
}

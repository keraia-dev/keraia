// SPDX-License-Identifier: AGPL-3.0-only

// Commands in place of the modules that will bring them, for the tests and for the processes of ./child.ts. What they
// record comes from the kernel or has the form the later modules need.

import type { Parts } from "../../src/app.ts";
import type { Projection } from "@keraia/kernel/core";
import { refuse } from "../../src/codes.ts";
import type { Limits } from "../../src/limits.ts";
import type { CommandHandler, Core, CreateModule } from "../../src/ports/index.ts";
import { createReview } from "../../src/review/index.ts";
import { claimRoutes } from "../commands/support.ts";

/** What goes wrong in a process of ./child.ts. */
export interface Fault {
  /** Steps that have to be passed in this order after the server is ready. At the last one it happens. */
  readonly at?: readonly string[];
  /** Then the process stands still until this file exists, and says so with the file `<until>.reached`. Without it the process kills itself. */
  readonly until?: string;
  /** Then the disk fails instead, once, and the process goes on. */
  readonly fails?: true;
  readonly limits?: Partial<Limits>;
}

/** A message that also wakes the session: one blob and two events. */
export const sendInput = ({ blobs }: Pick<Core, "blobs">): CommandHandler<"sendInput", Awaited<ReturnType<Core["blobs"]["store"]>>> => ({
  prepare: ({ body }) => blobs.store(body.text, { class: "chat" }),
  decide: (tx, { params, body, actor }, text) => tx.append(
    { type: "input.received", actor, session: params.session, data: { text, mode: body.mode, origin: "user" } },
    { type: "session.resumed", actor, session: params.session, data: { cause: "input" } },
  ),
  answer: ([event]) => ({ input: event!.id, blockedBy: null }),
});

const decidedVersions: Projection<Set<string>> = {
  init: () => new Set(),
  on: { "human.decided": (state, { data }) => { if ("claim" in data) state.add(`${data.claim} ${data.version}`); } },
};
/** Like that of CMD, but a version is decided once. */
const recordDecisions = (core: Core): CommandHandler<"recordDecisions"> => {
  const { command } = claimRoutes(core).recordDecisions as { command: CommandHandler<"recordDecisions"> };
  return {
    ...command,
    decide(tx, request, prepared) {
      const decided = tx.of(decidedVersions);
      const conflicts = request.body.decisions.flatMap((decision, index) => ("version" in decision && decided.has(`${decision.claim} ${decision.version}`) ? [{ index, code: "already_decided" as const }] : []));
      if (conflicts.length > 0) throw refuse("decision_conflict", { conflicts });
      return command.decide(tx, request, prepared);
    },
  };
};

const none: CreateModule = () => ({});
export const modules: Parts["modules"] = {
  read: none, http: none, sources: none, workspace: none, settings: none, audit: none, build: none, release: none, bundle: none,
  sessions: (core) => ({ routes: { sendInput: { command: sendInput(core) } } }),
  review: (core) => ({ routes: { ...createReview(core).routes, recordDecisions: { command: recordDecisions(core) } } }),
};

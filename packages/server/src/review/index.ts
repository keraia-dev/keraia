// SPDX-License-Identifier: AGPL-3.0-only

// REVIEW. The decisions of a person: approvals and refusals, edits, the glossary, and what follows from them. What needs a
// decision, and in which order, is packages/host/src/queue.

import { createQueue } from "@keraia/host";
import { BlobStore } from "@keraia/kernel/core";
import { readFrom } from "@keraia/kernel/document";
import { projectPaths } from "@keraia/kernel/project";
import { type CreateModule, parseCursor } from "../ports/index.ts";
import { recordDecisions } from "./decisions.ts";
import { editClaim } from "./edit.ts";
import { glossaryHandler } from "./glossary.ts";
import { createRechecks } from "./rechecks.ts";
import type { Reading } from "./views.ts";

export const createReview: CreateModule = (core) => {
  const { life, limits, site } = core;
  const queue = createQueue(core, { batch: limits.commandEvents });
  const rechecks = createRechecks(core, (document) => queue.wake([document]));
  // What a crash has left undone is ordinary work, so it waits until the server is ready and is no part of the recovery.
  let isAwake = false;
  life.onChange(({ state }) => {
    if (isAwake || state !== "ready") return;
    isAwake = true;
    rechecks.wake();
    queue.wake();
  });

  // Comments only. What is stored goes through the commit.
  const reading: Reading = { text: readFrom(new BlobStore(projectPaths(site.root).blobs)), received: (site.received && parseCursor(site.received.until)?.seq) ?? -1 };
  return { routes: { changeGlossary: { command: glossaryHandler(limits) }, recordDecisions: { command: recordDecisions(core, reading) }, editClaim: { command: editClaim(core, reading) } } };
};

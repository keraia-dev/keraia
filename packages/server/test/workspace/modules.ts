// SPDX-License-Identifier: AGPL-3.0-only

// For the tests and for the server processes of ./child.ts: a server whose only module is WORK.

import { KERNEL_ACTOR } from "@keraia/kernel/core";
import type { EventData, NewEvent } from "@keraia/schema";
import { SAMPLES } from "../../../schema/test/samples.ts";
import type { Parts } from "../../src/app.ts";
import { createRawAnswers } from "../../src/http/raw.ts";
import type { Core, CreateModule, State } from "../../src/ports/index.ts";
import { createReview } from "../../src/review/index.ts";
import { createWorkspace } from "../../src/workspace/index.ts";
import { settingsIn } from "../support/project.ts";

const none: CreateModule = () => ({});

/** `take` gets what every module gets. */
export const modulesWith = (take: (core: Core) => void): Parts["modules"] => ({
  read: none, http: createRawAnswers, review: createReview, sessions: none, sources: none, settings: none, audit: none, build: none, release: none, bundle: none,
  workspace: (core) => { take(core); return createWorkspace(core); },
});

export const SESSION = "01KE0000000000000000000001";
const [{ continues: _, ...FACTS }] = SAMPLES["session.started"] as [EventData<"session.started">];
export const started = (tx: State, session = SESSION): NewEvent => ({ type: "session.started", session, actor: KERNEL_ACTOR, data: { ...FACTS, ...settingsIn(tx) } });

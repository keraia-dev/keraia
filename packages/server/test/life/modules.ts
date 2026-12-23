// SPDX-License-Identifier: AGPL-3.0-only

// Modules and events that both the tests and the server processes of ./child.ts use.

import { KERNEL_ACTOR } from "@keraia/kernel/core";
import type { EventData, NewEvent, Ulid } from "@keraia/schema";
import { SAMPLES } from "../../../schema/test/samples.ts";
import type { Parts } from "../../src/app.ts";
import type { CreateModule, State } from "../../src/ports/index.ts";
import { createReview } from "../../src/review/index.ts";
import { settingsIn } from "../support/project.ts";

const none: CreateModule = () => ({});
export const modules: Parts["modules"] = { read: none, http: none, review: createReview, sessions: none, sources: none, workspace: none, settings: none, audit: none, build: none, release: none, bundle: none };

const [{ continues: _, ...SESSION }] = SAMPLES["session.started"] as [EventData<"session.started">];
const [{ inputs: __, ...REQUEST }] = SAMPLES["model.requested"] as [EventData<"model.requested">];
export const started = (tx: State, session: Ulid): NewEvent => ({ type: "session.started", session, actor: KERNEL_ACTOR, data: { ...SESSION, ...settingsIn(tx) } });
export const requested = (session: Ulid, call: Ulid): NewEvent => ({ type: "model.requested", session, actor: KERNEL_ACTOR, data: { ...REQUEST, call } });
export const aborted = (session: Ulid, call: Ulid): NewEvent => ({ type: "model.responded", session, actor: KERNEL_ACTOR, data: { call, attempt: 1, outcome: "error", error: "aborted" } });

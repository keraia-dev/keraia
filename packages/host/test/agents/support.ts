// SPDX-License-Identifier: AGPL-3.0-only

// The writer asks the colleague by itself here, on the real server with the real loop. Whatever a test finds out about an
// exchange it finds out twice: while the server runs, and in another one that has nothing but the ledger of the first.

import assert from "node:assert/strict";
import { DocumentView, documentState } from "@keraia/kernel/document";
import type { FauxScript, FauxTurn } from "@keraia/providers";
import type { Handle, LedgerEvent, Ulid } from "@keraia/schema";
import { type SessionRecord, sessionsState } from "../../src/loop/state.ts";
import { type Exchange, exchangeOf } from "../../src/agents/exchange.ts";
import { type Duo, type DuoOptions, duo } from "../../../server/test/agents/support.ts";
import { READY, type Request, type Scene, calls, ended, said, scene, text } from "../../../server/test/sessions/support.ts";

export { READY, calls, duo, ended, said, text };
export type { Duo, DuoOptions, Request, Scene };

export const HANDLE = /\b[esqc]:[0-9a-hjkmnp-tv-z]{5}\b/g;
/** The question of a test, and the one it puts when the test is about something else. */
export const ask = (given: Record<string, unknown> = {}): FauxTurn => calls(["ask_colleague", { purpose: "find", question: "Does retrieval help?", ...given }]);
/** The last result or message that a request brings. */
export const newest = (request: Request): string => said(request).at(-1)!;
export const handlesOf = (words: string, prefix = "[esqc]"): Handle[] => [...new Set(words.match(HANDLE) ?? [])].filter((handle) => new RegExp(`^${prefix}:`).test(handle)) as Handle[];

/** A session of the writer that is ready, with its script after the plan. */
export async function writing(options: Omit<DuoOptions, "script"> & { script: FauxScript }): Promise<{ run: Duo; writer: Ulid }> {
  const run = await duo({ ...options, script: [...READY, ...options.script] });
  return { run, writer: await run.planned() };
}

export interface Asked { readonly invocation: Ulid; readonly conversation?: Ulid; readonly how: "completed" | "failed" | "denied"; readonly reason?: string; readonly content: string; readonly output: Record<string, unknown> | null; readonly exchange: Exchange | undefined }
/** Every question of this session with what came of it, from the ledger. */
export async function questions(run: Scene, session: Ulid): Promise<Asked[]> {
  const found = run.read((state) => {
    const sessions = state.of(sessionsState);
    return sessions.sessions.get(session)!.steps.flatMap(({ invocations }) => invocations).filter(({ tool }) => tool === "ask_colleague")
      .map(({ id, end }) => ({ id, end: end!, conversation: sessions.conversations.get(id), exchange: exchangeOf(sessions, id, -1) }));
  });
  return Promise.all(found.map(async ({ id, end, conversation, exchange }): Promise<Asked> => {
    const done = run.of("tool.completed", session).find(({ data }) => data.invocation === id);
    return {
      invocation: id, how: end.how, content: end.content ? await run.text(end.content) : "", output: done ? JSON.parse(await run.text(done.data.output)) as Record<string, unknown> : null, exchange,
      ...(end.reason !== undefined && { reason: end.reason }), ...(conversation !== undefined && { conversation }),
    };
  }));
}
export const conversationsOf = (run: Scene): Ulid[] => run.of("session.branched").flatMap(({ session, data }) => (data.asked === undefined ? [] : [session!]));
export const viewOf = <T>(run: Scene, session: Ulid, look: (view: DocumentView) => T): T => run.read((state) => look(new DocumentView(state.of(documentState), session, () => undefined)));
/** Whether a session may use this handle. */
export const has = (run: Scene, session: Ulid, handle: Handle): boolean => viewOf(run, session, (view) => view.resolve(handle, Number.POSITIVE_INFINITY)?.read === true);
export const labelsOf = (run: Scene, session: Ulid): string[] => viewOf(run, session, (view) => [...view.claims.values()].map(({ handle, state, current }) => `${handle} ${state} ${current.version}`));

/** What the loop has derived about a session. Memory of the process is not in it. */
export const derived = (run: Scene, session: Ulid): string => JSON.stringify(run.read((state) => {
  const { lastInput: _, ...record } = state.of(sessionsState).sessions.get(session)! as SessionRecord & { lastInput?: unknown };
  return record;
}));

/**
 * Checks this now, and again in a server that begins with the ledger alone. It must see the same, and it must not go on
 * by itself. Returns the events, which every law holds for.
 */
export async function twice(run: Duo, sessions: readonly Ulid[], look: (run: Scene) => Promise<void> | void): Promise<LedgerEvent[]> {
  await look(run);
  const before = sessions.map((session) => derived(run, session));
  const root = run.crash();
  const events = await ended(run);
  const later = await scene({ root });
  await later.quiet();
  assert.deepEqual(sessions.map((session) => derived(later, session)), before, "the ledger says the same again");
  await look(later);
  assert.equal(later.requests().length, 0, "nothing goes on by itself");
  await later.stop();
  return events;
}

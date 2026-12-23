// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: `obligationsOf` gives one obligation without a session, or the gate looks only at the session at the head.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Desk } from "../../../kernel/test/document/support/desk.ts";
import { KERNEL } from "../../../kernel/test/document/support/desk.ts";
import { AUDITOR, newSession } from "../audit/support.ts";
import { DOCUMENT, LONG, newDocument, open } from "./support.ts";

/** The document goes on in a session whose commands ran without a sandbox. */
function bareSession(desk: Desk): string {
  const { data } = desk.ledger.events.findLast((event) => event.type === "session.started")! as { data: object };
  const [session, before] = [desk.id(), desk.session];
  desk.record({ type: "session.started", actor: KERNEL, session, data: { ...data, continues: { session: before, seq: desk.ledger.head.seq }, sandbox: { active: false, kind: "none" } } } as never);
  desk.session = session;
  return session;
}

test("RELEASE-11 one session without a sandbox blocks every release of its text and is named, also while drafting", LONG, async () => {
  const bare: string[] = [];
  const room = await open(newDocument({
    more(desk) {
      bare.push(bareSession(desk), bareSession(desk));
      newSession(desk, { auditor: AUDITOR });
    },
  }));
  const { releaseBlockers } = (await room.client.call("getDocument", { params: { document: DOCUMENT } })).ok();
  assert.deepEqual(releaseBlockers.map(({ code, session, resolve }) => [code, session, resolve]), bare.map((session) => ["sandbox_missing", session, "configure"]));

  const shown = await room.gate();
  const missing = () => shown.obligations.filter(({ code }) => code === "sandbox_missing");
  assert.equal(shown.state, "blocked");
  assert.deepEqual(missing().map(({ session, count, resolve, basis }) => [session, count, resolve, basis]), bare.map((session) => [session, 2, "configure", undefined]));

  // Nothing that a person can say takes it away.
  await room.settle(shown);
  const again = await room.gate();
  assert.deepEqual([again.state, new Set(again.obligations.map(({ code }) => code))], ["blocked", new Set(["sandbox_missing"])]);
  (await room.sign(again)).refused("release_not_ready");
});

test("RELEASE-11 a text that was read without a sandbox blocks it as well, and the source is named", LONG, async () => {
  let source: string | undefined;
  const room = await open(newDocument({
    more(desk) {
      const cited = desk.ledger.events.find((event) => event.type === "snapshot.extracted" && event.data.outcome === "ok")! as { data: { snapshot: string } };
      const stored = desk.ledger.events.find((event) => event.type === "snapshot.stored" && event.data.content.sha256 === cited.data.snapshot)! as { data: { source: string } };
      source = stored.data.source;
      desk.record({ type: "snapshot.extracted", actor: KERNEL, doc: null, data: { ...cited.data, unsandboxed: true } } as never);
    },
  }));
  const named = (items: readonly { code: string; source?: string; session?: string; resolve?: string }[]) => items.filter(({ code }) => code === "sandbox_missing").map((item) => [item.source, item.session, item.resolve]);
  const expected = [[source, undefined, "configure"]];
  assert.deepEqual(named((await room.client.call("getDocument", { params: { document: DOCUMENT } })).ok().releaseBlockers), expected);
  const shown = await room.gate();
  assert.deepEqual([shown.state, named(shown.obligations)], ["blocked", expected]);
});

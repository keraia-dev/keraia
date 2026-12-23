// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: `changeSince` without the merges, without the records or without the versions of the rules; `isSameBuild` always
// true; `finishRelease` builds again instead of writing what is stored.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { ALGORITHMS } from "@keraia/kernel/document";
import type { NewEvent } from "@keraia/schema";
import { KERNEL } from "../../../kernel/test/document/support/desk.ts";
import { createOutputs } from "../../src/build/outputs.ts";
import type { Parts } from "../../src/app.ts";
import type { Transaction } from "../../src/ports/index.ts";
import { files, out, recorded } from "../build/support.ts";
import { checkOf } from "../review/support.ts";
import { PAPER, newId, ofProject } from "./changes.ts";
import { LONG, type Room, newDocument, open } from "./support.ts";

const register = async (room: Room, source: string, title: string): Promise<NewEvent> => ofProject({
  type: "source.registered", actor: KERNEL,
  data: { source, aliases: [], csl: await room.core.blobs.store(JSON.stringify({ type: "article-journal", title, author: [{ family: "Doe", given: "Jane" }], issued: { "date-parts": [[2021]] } }), { class: "public" }), cslOrigin: "registry", via: "registry", responses: [] },
});

test("RELEASE-10 a source with another ID or another record voids the gate, although the document has the same hash", LONG, async (t) => {
  for (const { name, known, make } of [
    { name: "the source is merged into another one", known: true, make: async (room: Room) => room.record(ofProject({ type: "source.merged", actor: KERNEL, data: { from: PAPER, into: "doi:10.1000/journal", reason: "duplicate", responses: [] } })) },
    { name: "the registry has another record", make: async (room: Room) => room.record(await register(room, PAPER, "Another title")) },
  ]) await t.test(name, LONG, async () => {
    const room = await open(newDocument());
    if (known) {
      const journal = "doi:10.1000/journal";
      // As good a source as the other one, so that every label stays.
      const checks = (["D-ID", "D-RETRACT"] as const).map((code) => ofProject(checkOf(journal, code, "pass", newId(room), "")));
      await room.record(await register(room, journal, "The journal version"), ...checks);
    }
    const shown = await room.ready();
    await make(room);
    const { documentHash } = (await room.client.call("getDocument", { params: { document: "review" } })).ok();
    assert.equal(documentHash, shown.documentHash);
    assert.equal((await room.show(shown.release)).staleReason, "check_changed");
    const before = room.last.seq;
    assert.deepEqual((await room.sign(shown)).refused("release_stale").details, { staleReason: "check_changed" });
    assert.deepEqual(room.after(before), []);
  });
});

/** Builds as they are, but what is recorded of them or stored for them was changed by an earlier program. */
const builderOf = (change: { event?: (event: NewEvent) => NewEvent; content?: (content: string) => string }): Parts["createOutputs"] => (deps) => createOutputs({
  ...deps,
  blobs: { ...deps.blobs, read: (blob) => deps.blobs.read(blob), store: (content, label) => deps.blobs.store(typeof content === "string" ? change.content?.(content) ?? content : content, label) } as typeof deps.blobs,
  journal: {
    ...deps.journal, read: (build) => deps.journal.read(build), follow: (listener) => { deps.journal.follow(listener); },
    record: (decide, command) => deps.journal.record((tx) => decide({ get head() { return tx.head; }, get kernel() { return tx.kernel; }, of: (projection) => tx.of(projection), append: (...events) => { tx.append(...events.map((event) => change.event?.(event) ?? event)); } } satisfies Transaction), command),
  },
});

test("RELEASE-10 a build of another version of the program cannot be signed", LONG, async (t) => {
  for (const name of Object.keys(ALGORITHMS)) await t.test(name, LONG, async () => {
    const older = builderOf({ event: (event) => (event.type === "document.built" ? { ...event, data: { ...event.data, algorithms: { ...event.data.algorithms, [name]: `${ALGORITHMS[name]!.split("@")[0]}@99` } } } : event) });
    const room = await open(newDocument(), { createOutputs: older });
    let shown = await room.gate();
    if (shown.state === "blocked") { await room.settle(shown); shown = await room.gate(); }
    assert.deepEqual([shown.state, shown.staleReason], ["stale", "program_changed"]);
    (await room.sign(shown)).refused("release_stale");
  });
});

test("RELEASE-10 if a second build gives other bytes, the gate says that the build is not deterministic", LONG, async () => {
  let count = 0;
  const room = await open(newDocument(), { createOutputs: builderOf({ content: (content) => (content.startsWith("%") || content.startsWith("\\documentclass") ? `${content}% build ${count++}\n` : content) }) });
  const shown = await room.gate();
  assert.ok(count > 0, "no file was changed, so this test would prove nothing");
  assert.deepEqual(shown.obligations.filter(({ code }) => code === "build_not_deterministic").map(({ resolve }) => resolve), ["rerun"]);
  await room.settle(shown);
  const again = await room.gate();
  assert.deepEqual([again.state, again.obligations.map(({ code }) => code)], ["blocked", ["build_not_deterministic"]]);
});

test("RELEASE-10 what is published are the bytes that the gate has stored, also when the source changes right after the signature", LONG, async () => {
  const room = await open(newDocument());
  const shown = await room.ready();
  const step = room.seams.steps.hold("finish.begin");
  const { job } = (await room.sign(shown)).ok() as { job: { job: string } };
  await step.reached;
  await room.record(await register(room, PAPER, "Another title"));
  step.release();
  assert.equal(await room.ended(job.job), "succeeded");
  const { data } = room.events("document.built").at(-1)!;
  assert.equal(data.build, room.events("release.signed")[0]!.data.build);
  assert.deepEqual(files(room.root), recorded(room.root, data));
  assert.deepEqual(new Set(shown.files.map(({ path }) => path)), new Set(Object.keys(files(room.root)).map((path) => `out/review/${path}`)));
  assert.equal(room.events("document.built").filter(({ seq }) => seq > room.events("release.signed")[0]!.seq).length, 0);
});

test("RELEASE-10 a file that somebody has edited stays, and the job names it", LONG, async () => {
  const room = await open(newDocument());
  const first = await room.ready();
  const { job } = (await room.sign(first)).ok() as { job: { job: string } };
  await room.ended(job.job);
  writeFileSync(out(room.root, "review.tex"), "My own words.\n");
  // The next release of the document, with another text.
  await room.begin({});
  await room.submit();
  const second = await room.ready();
  const next = (await room.sign(second)).ok() as { job: { job: string } };
  assert.equal(await room.ended(next.job.job), "succeeded");
  const { result } = (await room.client.call("getJob", { params: { job: next.job.job } })).ok();
  assert.deepEqual(result?.notWritten, ["out/review/review.tex"]);
  assert.equal(readFileSync(out(room.root, "review.tex"), "utf8"), "My own words.\n");
});

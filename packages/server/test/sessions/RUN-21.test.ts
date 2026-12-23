// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { digestAt, sessionsState } from "@keraia/host";
import { BlobStore } from "@keraia/kernel/core";
import { DocumentView, documentState, labelClaims, readFrom } from "@keraia/kernel/document";
import { projectPaths } from "@keraia/kernel/project";
import type { Handle, LedgerEvent } from "@keraia/schema";
import { replay } from "./replay.ts";
import { type Request, type Scene, READY, STATEMENT, calls, deskIn, ended, handleIn, paraphrase, said, scene, test, text, wrote } from "./support.ts";

/** What there is on one path: its own events, and those before the point at which it left the other. */
const pathOf = (run: Scene, session: string, parent?: { session: string; from: number }): LedgerEvent[] =>
  run.events().filter((event) => event.session === undefined || event.session === session || (parent !== undefined && event.session === parent.session && event.seq <= parent.from));

const labelsOf = (events: readonly LedgerEvent[], session: string) => {
  const view = new DocumentView(replay(events).of(documentState), session, () => undefined);
  return [...labelClaims(view).values()].map(({ claim, result }) => [claim.handle, result.label, result.by, result.reason]);
};

test("RUN-21 a branch knows what stands on its own path and nothing else", async () => {
  let foreign: Handle;
  const run = await scene({
    checker: true,
    script: [
      ...READY, calls(["search", { query: "dense" }]), (request: Request) => calls(["read", { source: handleIn(request, "s") }]),
      (request: Request) => calls(wrote(`${paraphrase(handleIn(request, "e"))}\n${STATEMENT}`)), text("Written."),
      // On Y another passage is read.
      calls(["search", { query: "more" }]), (request: Request) => calls(["read", { source: handleIn(request, "s") }]), text("Read."),
      // On X its handle is used.
      () => calls(wrote(paraphrase(foreign), { section: "limits" }), ["read", { source: "s:00000" }]), text("I cannot."),
    ],
  });
  const x = await run.planned();
  await run.say(x, "Write.");
  await run.rests(x, "idle");
  const [, claim, statement] = run.of("claim.asserted");
  const handles = run.of("handle.issued").filter(({ data }) => data.target.kind === "claim").map(({ data }) => data.handle);
  // Decided before the paths part, so it holds on both.
  run.person((tx, actor) => tx.append({ type: "human.decided", actor, session: x, data: { decision: "sign", claim: statement!.data.claim, version: 1, on: statement!.hash } }));
  const from = run.records.history.head.seq;
  const y = (await run.client.call("branchSession", { params: { session: x }, body: { from } })).ok().session.session;

  await run.say(y, "Read more.");
  await run.rests(y, "idle");
  foreign = run.of("handle.issued").findLast(({ session, data }) => session === y && data.target.kind === "fragment")!.data.handle;
  await run.core.journal.record((tx) => { deskIn(tx, y).verdict(handles[1]!, "M-SUPPORT-CHECK", "pass"); });
  run.person((tx, actor) => tx.append({ type: "human.decided", actor, session: y, data: { decision: "accept_unverified", claim: claim!.data.claim, version: 1, on: claim!.hash } }));

  await run.say(x, "Use the other passage.");
  await run.rests(x, "idle");
  // The kernel says that this session has never read it, and nothing is recorded.
  const [refused, unknown] = run.requests().at(-1)!.messages.findLast((message) => message.role === "tool")!.results;
  assert.match(refused!.text, /was refused as a whole[\s\S]*not_read_before/);
  assert.match(unknown!.text, /was not given to you here/);
  assert.equal(run.of("claim.asserted").length, 3);

  // Whatever is shown of a branch equals what the same code says where the other branch never was.
  const all = run.events();
  const paths = [{ session: x, own: pathOf(run, x) }, { session: y, own: pathOf(run, y, { session: x, from }) }];
  const read = readFrom(new BlobStore(projectPaths(run.root).blobs));
  for (const { session, own } of paths) {
    assert.ok(own.length < all.length);
    assert.deepEqual(labelsOf(all, session), labelsOf(own, session));
    const [whole, alone] = [replay(all), replay(own)];
    assert.equal(digestAt(whole.of(sessionsState), whole.of(documentState), session, read), digestAt(alone.of(sessionsState), alone.of(documentState), session, read));
  }
  assert.notDeepEqual(labelsOf(all, x), labelsOf(all, y));

  // Switching computes the document anew, both ways.
  const select = async (branch: string, expected: string) => (await run.client.call("selectBranch", { params: { document: "review" }, body: { branch, expected } })).ok();
  for (const [to, from] of [[1, 0], [0, 1]] as const) {
    const { changed, document } = await select(paths[to]!.session, paths[from]!.session);
    const wanted: Record<string, number> = {};
    for (const [, label] of labelsOf(paths[to]!.own, paths[to]!.session)) if (label !== "none") wanted[label!] = (wanted[label!] ?? 0) + 1;
    assert.deepEqual([changed, document.branch, Object.fromEntries(Object.entries(document.labels).filter(([, count]) => count > 0))], [true, paths[to]!.session, wanted]);
    assert.equal(document.labels.accepted_unverified, to);
  }
  assert.equal((await select(x, x)).changed, false);
  assert.ok(!said(run.requests().at(-1)!).join("\n").includes("The support check has answered"));
  await ended(run);
});

test("RUN-21 a session goes on writing on its branch while another one is the document", async () => {
  const run = await scene({ script: [...READY, calls(wrote(STATEMENT)), text("Written."), calls(wrote("Another line.", { section: "limits" })), text("Written.")] });
  const x = await run.planned();
  const from = run.records.history.head.seq;
  const y = (await run.client.call("branchSession", { params: { session: x }, body: { from } })).ok().session.session;
  await run.say(y, "Write.");
  await run.rests(y, "idle");
  await run.say(x, "Write.");
  await run.rests(x, "idle");
  const sections = (session: string) => run.read((state) => [...new DocumentView(state.of(documentState), session, () => undefined).claims.values()].map(({ section, slot }) => `${section} ${slot}`));
  assert.deepEqual([sections(x), sections(y)], [["limits heading", "limits body"], ["results heading", "results body"]]);
  await ended(run);
});

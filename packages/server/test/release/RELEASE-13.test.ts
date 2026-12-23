// SPDX-License-Identifier: AGPL-3.0-only

// Mutations: `Retractions` without the wait after a start; results that are recorded only when all of them are there; a
// limit on the number of works that are asked about.

import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeRegistries } from "../../../kernel/test/support/registry.ts";
import { NONE, statementFor, paragraph } from "../audit/support.ts";
import { LONG, type Room, copyOf, newDocument, open } from "./support.ts";

const SOURCES = 200;
const id = (n: number): string => `2301.${String(10_000 + n)}`;

/** One statement for each preprint, so that every one of them is cited. */
const world = () => new FakeRegistries(...Array.from({ length: SOURCES }, (_, n) => ({ title: `Preprint number ${n}`, authors: ["Jane Doe"], year: 2023, arxiv: id(n) })));
function manySources() {
  return newDocument({
    claims: 2, auditor: NONE,
    more(desk) {
      const body = Array.from({ length: SOURCES }, (_, n) => {
        const [evidence] = desk.paper({ id: `arxiv:${id(n)}`, section: "results", text: paragraph(n), csl: { type: "article", title: `Preprint number ${n}`, author: [{ family: "Doe", given: "Jane" }], issued: { "date-parts": [[2023]] } } });
        return `${statementFor(n)} [[${evidence!}]].`;
      });
      desk.write(body.join("\n"), { section: "limits", title: "Limits" });
    },
  });
}

/** Requests to each host with their times, by the clock on the wall, which goes on from one start to the next. */
const spacing = (times: readonly number[]): number => Math.min(...times.slice(1).map((time, i) => time - times[i]!));

test("RELEASE-13 two hundred preprints are asked about one after the other, also over a restart in the middle, and nobody is asked twice", { timeout: 600_000 }, async () => {
  const review = manySources();
  const [requests, all] = [[] as { host: string; url: string; at: number }[], world()];
  const watch = (room: () => Room) => (url: string) => { requests.push({ host: new URL(url).hostname, url, at: room().seams.clock.now() }); return undefined; };
  let room!: Room;
  const start = async (root: string, at?: number) => { room = await open({ root }, { world: all, site: watch(() => room), ...(at !== undefined && { at }) }); };
  await start(review.root);
  const recorded = () => room.events("check.recorded").filter(({ data }) => data.code === "D-RETRACT" && "source" in data.target && data.target.snapshot === undefined).length;

  const { release, job } = await room.startGate();
  const progress: string[] = [];
  while (recorded() < 50) {
    room.seams.clock.advance(100);
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    const shown = room.core.jobs.view(job.job)!.progress;
    if (shown && progress.at(-1) !== `${shown.done} of ${shown.total}`) progress.push(`${shown.done} of ${shown.total}`);
  }
  // Each work counts, as soon as it is through.
  assert.ok(progress.length > 3 && progress.every((step) => step.endsWith(` of ${SOURCES + 1}`)), JSON.stringify(progress.slice(0, 5)));
  const [copy, before, stopped] = [copyOf(room.root), recorded(), room.seams.clock.now()];
  await room.stop();
  const asked = requests.length;

  await start(copy, stopped);
  assert.equal((await room.show(release)).state, "interrupted");
  assert.equal(recorded(), before);
  const again = await room.startGate();
  assert.equal(again.release, release);
  assert.equal(await room.ended(again.job.job), "succeeded");
  assert.equal(recorded(), SOURCES + 1, "a work was left out, or asked about twice");
  assert.ok(requests.length > asked);

  const hosts = Map.groupBy(requests, ({ host }) => host);
  // Whether a preprint was withdrawn, DataCite says for arXiv, and that in lists. So arXiv itself, which allows one request
  // in 3 s, is not asked at all, and 200 preprints take two minutes instead of ten.
  assert.deepEqual([...hosts.keys()].sort(), ["api.crossref.org", "api.datacite.org", "api.openalex.org", "doi.org"].filter((host) => hosts.has(host)));
  for (const [host, pace] of [["api.datacite.org", 600], ["api.openalex.org", 200]] as const) {
    const times = hosts.get(host)!.map(({ at }) => at);
    assert.ok(times.length > 1 && spacing(times) >= pace, `${host} is asked every ${spacing(times)} ms`);
  }
  // The first request after the restart waits as long as any registry asks for, because nobody knows when the last one was.
  assert.ok(requests[asked]!.at - stopped >= 3_000);
});

test("RELEASE-13 a request of a session waits for one request of the gate and not for all of them", LONG, async () => {
  const review = newDocument({ claims: 40 });
  const room = await open(review, { world: new FakeRegistries(...Array.from({ length: 10 }, (_, n) => ({ title: `Paper number ${n}`, authors: ["Jane Doe"], year: 2020, doi: `10.1000/p${n}` }))) });
  const { job } = await room.startGate();
  while (room.net.requests.filter((url) => url.includes("openalex")).length < 1) { room.seams.clock.advance(100); await new Promise((resolve) => { setTimeout(resolve, 0); }); }
  const behind = room.net.requests.length;
  let isThrough = false;
  const own = room.core.net.fetch("https://api.openalex.org/works/W7", { accept: "application/json", store: { class: "public" }, maxAgeMs: 0 }).then(() => { isThrough = true; });
  await room.pass(own, 100);
  assert.ok(isThrough);
  const queued = room.net.requests.slice(behind).findIndex((url) => url.endsWith("/works/W7"));
  assert.ok(queued <= 2, `${queued} requests of the gate went first`);
  await room.ended(job.job);
});

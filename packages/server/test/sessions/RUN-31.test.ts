// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { READY, ended, scene, test, text } from "./support.ts";

const CASES: [words: string, urls: string[]][] = [
  ["Read https://en.wikipedia.org/wiki/Mercury_(planet), please.", ["https://en.wikipedia.org/wiki/Mercury_(planet)"]],
  ["Read this (https://en.wikipedia.org/wiki/Mercury_(planet)).", ["https://en.wikipedia.org/wiki/Mercury_(planet)"]],
  ["[Mercury](https://en.wikipedia.org/wiki/Mercury_(planet)) and [others](https://example.org/a).", ["https://en.wikipedia.org/wiki/Mercury_(planet)", "https://example.org/a"]],
  ["(see https://example.org/b; or https://example.org/c?x=[1])", ["https://example.org/b", "https://example.org/c?x=[1]"]],
  ["Compare 'https://example.org/d' with https://en.wikipedia.org/wiki/Hilbert's_problems!", ["https://example.org/d", "https://en.wikipedia.org/wiki/Hilbert's_problems"]],
  ["Read https://example.org/e). And https://example.org's front page, 'https://example.org/f','https://example.org/g'...", ["https://example.org/e", "https://example.org/", "https://example.org/f", "https://example.org/g"]],
];

test("RUN-31 an address in a message leads to the page that the person has named", async () => {
  const run = await scene({ script: [...READY, ...CASES.map(() => text("I see.")), text("I see.")] });
  const session = await run.planned();
  for (const [words, urls] of CASES) {
    const { length } = run.of("handle.issued");
    await run.say(session, words);
    await run.rests(session, "idle");
    assert.deepEqual(run.of("handle.issued").slice(length).map(({ data: { target } }) => target.kind === "web" && target.url), urls, words);
  }
  // As much as a message holds, and the server answers others meanwhile.
  const began = performance.now();
  await run.say(session, `https://example.org/${")".repeat(250_000)}`);
  assert.ok(performance.now() - began < 5_000);
  await run.rests(session, "idle");
  await ended(run);
});

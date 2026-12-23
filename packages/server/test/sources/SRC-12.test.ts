// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import type { FauxTurn } from "@keraia/providers";
import type { ProjectConfig } from "@keraia/schema";
import { answer, scriptedModels } from "./models.ts";
import { handleFor, html, of, planned, startSources } from "./support.ts";

const PAGE = "https://notes.example.org/book";
/** So long that the extractor is asked three times. */
const BOOK = html(Array.from({ length: 1_600 }, (_, i) => `<p>Finding ${i} says that the retriever improves recall by ${i}% on the public questions of that year, which is more than the baseline had reached before.</p>`).join(""), "<title>Notes</title>");
const config = (project: ProjectConfig): ProjectConfig => ({ ...project, roles: { ...project.roles, extractor: "extractor" } });
const FAILURES: Record<string, FauxTurn> = { "does not answer": { steps: [{ fail: "content_policy" }] }, "answers something else": { steps: [{ text: "I would rather talk about soup." }] } };

for (const [how, turn] of Object.entries(FAILURES)) {
  test(`SRC-12 what the extractor has chosen from the beginning of a long text is shown and not paid for again when it ${how} about the rest`, { timeout: 60_000 }, async () => {
    const models = scriptedModels({ extractor: [answer({ cards: [{ passage: 3, gist: "Early." }] }), turn, turn, turn, answer({ cards: [] }), answer({ cards: [] }), answer({ cards: [] })] });
    const server = await startSources({ site: () => BOOK, models, config });
    await server.core.journal.record((tx) => { tx.append(...planned("Does retrieval help?")); });
    const handle = await handleFor(server, `url:${PAGE}`);
    const { content, output } = await server.call("web_read", { source: handle });
    assert.equal(output.fragments.length, 1, content.slice(0, 2_000));
    const [, total, unseen] = /^1 of (\d+) passages, chosen for the question of the plan; the last (\d+) were not looked at\./m.exec(content)!.map(Number);
    assert.ok(total! > unseen! && unseen! > total! / 3, content.slice(0, 2_000));

    const paid = models.requests("extractor").length;
    assert.equal((await server.call("web_read", { source: handle })).content.split("\n").slice(3).join("\n"), content.split("\n").slice(3).join("\n"));
    assert.equal(models.requests("extractor").length, paid);
    assert.equal(of(server.events, "model.requested").length, paid);
  });
}

test("SRC-12 that nothing was found is not said of the part that nobody has looked at", { timeout: 60_000 }, async () => {
  const models = scriptedModels({ extractor: [answer({ cards: [] }), { steps: [{ fail: "content_policy" }] }] });
  const server = await startSources({ site: () => BOOK, models, config });
  await server.core.journal.record((tx) => { tx.append(...planned("Does retrieval help?")); });
  const { content } = await server.call("web_read", { source: await handleFor(server, `url:${PAGE}`) });
  assert.match(content, /^No passage seemed to bear on the question of the plan; the last \d+ were not looked at\.\nPage 1 of/m);
});

// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { ended, test } from "../sessions/support.ts";
import { WORDS, documentOf, world } from "../whole/world.ts";

/** The settings name `extract`. What else the person chose for this session is what counts. */
for (const [choice, wanted] of [["second", { extract: 0, second: 1 }], ["none", { extract: 0, second: 0 }], [undefined, { extract: 1, second: 0 }]] as const) {
  test(`SRC-11 a session whose extractor is ${choice ?? "that of the settings"} sends the text of a paper to nobody else`, async () => {
    const run = await world();
    const session = await run.create(choice === undefined ? {} : { roles: { extractor: choice } });
    await run.say(session, WORDS[0]);
    await run.finish();
    const { extract, second } = run.asked();
    assert.deepEqual({ extract, second }, wanted);
    assert.equal(documentOf(run).length, 3);
    const named = run.of("session.started")[0]!.data.roles.extractor;
    const asked = run.of("model.requested").filter(({ data }) => data.role === "extractor").map(({ data }) => data.model);
    assert.deepEqual(asked, named.method === "llm" ? [named.model] : []);
    await ended(run);
  });
}

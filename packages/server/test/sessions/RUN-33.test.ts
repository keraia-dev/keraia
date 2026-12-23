// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import type { FauxTurn } from "@keraia/providers";
import { READY, calls, ended, scene, standing, test, text, wrote } from "./support.ts";

/** What the model is told of its calls, and what became of the session. */
async function answered(turn: FauxTurn) {
  const run = await scene({ script: [...READY, turn, text("Done.")] });
  const session = await run.planned();
  await run.say(session, "Go.");
  await run.until(() => standing(run, session).state !== "running", "an end");
  const results = run.requests().at(-1)!.messages.flatMap((message) => ("results" in message ? message.results.map((result) => result.text) : []));
  const came = { state: standing(run, session).state, requests: run.requests().length, ran: run.tools.ran.length, denied: run.of("tool.denied").map(({ data }) => data.reason), errors: run.seams.log.entries.filter(({ level }) => level === "error") };
  await ended(run);
  return { ...came, last: results.at(-1) };
}

test("RUN-33 half a character in the name or in the ID of a call does not cost the answer that has been paid for", async () => {
  for (const step of [{ call: "search\ud800", json: "{}" }, { call: "find", json: `{"query":"x"}`, id: "call\udfff1" }]) {
    const { last, ran, denied, ...came } = await answered({ steps: [step] });
    assert.deepEqual(came, { state: "idle", requests: 4, errors: [] });
    if (step.id === undefined) assert.deepEqual([ran, denied, last?.startsWith("There is no tool ")], [0, ["unknown_tool"], true]);
    else assert.deepEqual([ran, denied], [1, []]);
  }
});

test("RUN-33 arguments with half a character are refused with the reason before the tool sees them, and an escape that only looks like one is text", async () => {
  for (const turn of [{ steps: [{ call: "find", json: `{"query":"dense \\ud835 retrieval"}` }] }, { steps: [{ call: "find", json: `{"query":"\\\\\\udc65"}` }] }, calls(wrote("The retriever \ud800 helps."))]) {
    const { last, ...came } = await answered(turn);
    assert.deepEqual(came, { state: "idle", requests: 4, ran: 0, denied: ["invalid_arguments"], errors: [] });
    assert.match(last!, /half of a character/);
  }
  for (const json of [`{"query":"the pair \\ud835\\udc65 is one character"}`, `{"query":"the text \\\\ud800 has a backslash"}`]) {
    const { ran, denied, errors } = await answered({ steps: [{ call: "find", json }] });
    assert.deepEqual([ran, denied, errors], [1, [], []], json);
  }
});

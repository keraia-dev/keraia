// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planBundle, writeBundle } from "@keraia/audit/bundle";
import { buildDocument } from "@keraia/kernel/document";
import { openProject } from "../../../kernel/test/support/project.ts";
import type { Tool } from "@keraia/host";
import type { BlobRef, LedgerEvent } from "@keraia/schema";
import { PAPER, READY, calls, deskIn, handleIn, said, scriptedTools, test, text } from "../sessions/support.ts";
import { duo } from "./support.ts";

const SOURCE = "doi:10.1000/dense";
const QUOTED = PAPER.slice(60, 160);
const CANARY = "I ask you with these very words";

/** Every blob that an event names. */
function blobsIn(value: unknown): BlobRef[] {
  if (typeof value !== "object" || value === null) return [];
  if ("sha256" in value && "class" in value) return [value as BlobRef];
  return Object.values(value).flatMap(blobsIn);
}

test("AGENT-56 a message with a passage names its source, and an export leaves the texts of both sides out", async () => {
  // The article is closed: nobody may pass its text on.
  const { tools: usual, ...tools } = scriptedTools();
  const read: Tool = { ...usual.find(({ spec }) => spec.name === "read")!, run: async ({ session }) => (tx) => ({
    output: {}, content: `${deskIn(tx, session).paper({ text: PAPER, redistributable: false }).join(" ")} ${PAPER}`, sources: [SOURCE],
  }) };
  const run = await duo({
    tools: { ...tools, tools: [...usual.filter(({ spec }) => spec.name !== "read"), read] },
    script: [
      ...READY,
      calls(["search", { query: "dense retrieval" }]),
      (request) => calls(["read", { source: handleIn(request, "s") }]),
      (request) => calls(["ask_colleague", { purpose: "second_opinion", question: `${CANARY}: does it say so?`, passages: [handleIn(request, "e")] }]),
      text("Done."),
    ],
    colleague: [text(`It says "${QUOTED}".`)],
  });
  const writer = await run.planned();
  await run.say(writer, "Go.");
  await run.rests(writer, "idle");
  const [branched] = run.of("session.branched");
  const talk = branched!.session!;
  assert.ok(said(run.asked()[0]!).join("\n").includes(QUOTED), "the passage has crossed");

  // Whatever holds its words says whose they are.
  const holders: string[] = [];
  const events = run.events().filter(({ session }) => session === talk || session === writer);
  for (const event of events) for (const blob of blobsIn(event.data)) {
    const words = await run.text(blob);
    if (blob.class === "public") assert.ok(!words.includes(QUOTED) && !words.includes(CANARY), `${event.type} is public`);
    if (event.session !== talk || !words.includes(QUOTED)) continue;
    holders.push(event.type);
    assert.ok(blob.class === "model_traffic" && blob.sources.includes(SOURCE), `${event.type}: ${JSON.stringify(blob)}`);
  }
  assert.ok(holders.includes("input.received") && holders.includes("model.responded"), holders.join());
  const answer = run.of("tool.completed", writer).at(-1) as LedgerEvent<"tool.completed">;
  assert.deepEqual([answer.data.content.class, "sources" in answer.data.content && answer.data.content.sources.includes(SOURCE as never)], ["model_traffic", true]);

  await run.stop();
  // A bundle shows what a build has made of the ledger, so there has to be one.
  const project = openProject(run.root, { config: { project: { name: "scene" } }, policy: { schema: "keraia/policy@1" } });
  const { ledger, blobs, out } = project.paths;
  buildDocument(project, { session: writer, out });
  const { head } = project.ledger;
  project.close();
  const plan = await planBundle({ events: join(ledger, "events.jsonl"), blobs, head }, { document: "review" });
  const folder = mkdtempSync(join(tmpdir(), "keraia-test-"));
  try {
    await writeBundle(plan, join(folder, plan.file), { sync: () => {} });
    const bytes = readFileSync(join(folder, plan.file)).toString("latin1");
    // The archive does not compress, so its bytes are the texts. The query of the search is public and shows that.
    for (const words of [QUOTED, CANARY]) assert.ok(!bytes.includes(words), words);
    assert.ok(bytes.includes(talk), "the conversation itself is in it");
  } finally {
    rmSync(folder, { recursive: true });
  }
  for (const { class: kind, included } of plan.blobs) if (["chat", "work", "model_traffic"].includes(kind)) assert.equal(included, 0, kind);
});

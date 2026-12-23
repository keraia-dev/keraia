// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { appendFileSync, cpSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { LedgerEvent } from "@keraia/schema";
import { BundleError, type BundleErrorCode, type BundleProject, planBundle, writeBundle } from "../../src/bundle/index.ts";
import { BlobStore, Ledger, jcs, sha256 } from "../../../kernel/src/core/index.ts";
import { KERNEL } from "../../../kernel/test/document/support/desk.ts";
import { fakeRuntime, tempDir } from "../../../kernel/test/support/env.ts";
import { Bench, type Made, assertOthersWork, checkBench, draftBench, releaseBench } from "../verify/support/bench.ts";
import { piecesOf } from "../verify/support/forge.ts";

const refused = async (code: BundleErrorCode, plan: Promise<unknown>, about?: RegExp): Promise<BundleError> => {
  const error = await plan.then(() => assert.fail("it was not refused"), (reason: unknown) => reason);
  assert.ok(error instanceof BundleError, String(error));
  assert.equal(error.code, code, error.message);
  if (about) assert.match([error.message, ...error.items].join(" "), about);
  return error;
};
const projectOf = (bench: Bench): BundleProject => ({ events: join(bench.project.paths.ledger, "events.jsonl"), blobs: bench.project.paths.blobs, head: bench.head });
/** A copy of the project that may be damaged. */
const copyOf = ({ events, blobs, head }: BundleProject): BundleProject & { root: string; store: BlobStore } => {
  const root = tempDir();
  cpSync(join(events, ".."), root, { recursive: true });
  cpSync(blobs, join(root, "blobs"), { recursive: true });
  return { root, events: join(root, "events.jsonl"), blobs: join(root, "blobs"), head, store: new BlobStore(join(root, "blobs"), fakeRuntime()) };
};
const contentOf = ({ bytes }: Pick<Made, "bytes">): Map<string, string> => new Map(piecesOf(bytes).map(({ name, content }) => [name.slice(name.indexOf("/") + 1), Buffer.from(content).toString("latin1")]));

describe("the plan of a bundle", () => {
  const draft = draftBench();
  const project = projectOf(draft);

  test("is the same for the same project, on any day, in any time zone, and while the ledger grows", async () => {
    const first = await planBundle(project, { document: "review" });
    const zone = process.env["TZ"];
    try {
      process.env["TZ"] = "Pacific/Kiritimati";
      assert.deepEqual(await planBundle(copyOf(project), { document: "review" }), first);
    } finally {
      if (zone === undefined) delete process.env["TZ"]; else process.env["TZ"] = zone;
    }
    const grown = copyOf(project);
    const ledger = Ledger.open(grown.root, { runtime: fakeRuntime(9) });
    ledger.append([{ type: "source.registered", actor: KERNEL, doc: null, data: { source: "doi:10.1000/dense", aliases: [], csl: grown.store.put("{}", { class: "public" }), cslOrigin: "registry", via: "registry", responses: [] } }]);
    ledger.close();
    assert.deepEqual(await planBundle(grown, { document: "review" }), first);
    // Half a line is what a writer leaves while it writes.
    appendFileSync(grown.events, "{\"actor\":");
    assert.deepEqual(await planBundle(grown, { document: "review" }), first);
  });

  test("tells the exact size and the digest of the archive before a byte of it is written", async () => {
    const release = releaseBench();
    for (const made of [await draft.bundle(), await release.bundle({ release: release.release }), await checkBench().bundle()]) {
      assert.equal(made.bytes.length, made.plan.bytes);
      const files = contentOf(made);
      assert.equal(sha256(Buffer.from(files.get("tagmanifest-sha256.txt")!, "latin1")), made.plan.digest);
      assert.deepEqual([...files.keys()], made.plan.files.map(({ path }) => path));
      assert.ok(made.plan.file.includes(made.plan.digest.slice(7, 13)));
    }
  });

  test("shows what will be hidden and what will be missing, and why", async () => {
    const { events, excluded, blobs, head } = await planBundle(project, { document: "review" });
    const hidden = events.filter((one) => one.hidden > 0);
    assert.deepEqual([...new Set(hidden.map(({ document }) => document))], ["other"]);
    // The other document has looked at a source of this one, and what it found is no secret.
    assert.deepEqual(events.filter((one) => one.document === "other" && one.full > 0).map(({ type, hidden }) => [type, hidden]), [["check.recorded", 0]]);
    assert.equal(events.reduce((sum, one) => sum + one.full + one.hidden, 0), head.head.seq + 1);
    assert.ok(excluded.some(({ reason, blob }) => reason === "not_selected" && blob.class === "chat"));
    assert.deepEqual(blobs.filter(({ included }) => included > 0).map((one) => one.class), ["public", "source_text"]);
    const more = await planBundle(project, { document: "review", included: { chat: true } });
    assert.ok(more.blobs.some((one) => one.class === "chat" && one.included > 0));
    assert.notEqual(more.digest, (await planBundle(project, { document: "review" })).digest);
  });

  test("gives nothing of another document away: not a word, not a name, not a file, not a hash of one", async () => {
    const CANARY = "Zanzibar";
    const bench = new Bench();
    const [handle] = bench.work({ text: "The dense retriever outperforms a strong Lucene system on every question set that was tried in the experiments of the paper." });
    bench.line(`The authors report that "outperforms a strong Lucene system" [[${handle!}]].`);
    const before = bench.ledger.events.length;
    bench.otherDocument("doi:10.1000/dense", undefined, () => { bench.work({ isUnread: true, doi: "10.1000/secret", title: `The Trade of ${CANARY} in Spices`, author: "Ada Nobody", text: `Nobody but the other document has read about the harbour of ${CANARY} and what was sold there.` }); });
    const secret = bench.ledger.events.slice(before);
    assert.ok(secret.length > 10 && bench.world.works.some(({ title }) => title.includes(CANARY)));
    bench.build();
    const files = contentOf(await bench.bundle());
    const mine = JSON.stringify(bench.ledger.events.slice(0, before));
    // Checks of the shared source are shown, wherever they were made. Their answers are not a secret.
    const hashes = secret.filter(({ data }) => !JSON.stringify(data).includes("10.1000/dense")).flatMap(({ data }) => JSON.stringify(data).match(/sha256:[0-9a-f]{64}/g) ?? []).filter((hash) => !mine.includes(hash));
    assert.ok(hashes.length > 5);
    for (const [path, content] of files) for (const word of [CANARY, "CANARY", "10.1000/secret", "Nobody but", ...hashes.flatMap((hash) => [hash, hash.slice(7), hash.slice(9)])]) assert.ok(!content.includes(word) && !path.includes(word), `${path} has ${word}`);
  });

  test("shows a retraction that another document found", async () => {
    const bench = draftBench({ noOther: true });
    bench.otherDocument("doi:10.1000/dense", "retraction");
    bench.build();
    const shown = contentOf(await bench.bundle()).get("data/ledger/events.jsonl")!.split("\n").filter(Boolean).map((line) => JSON.parse(line) as LedgerEvent);
    const checks = shown.filter((event) => event.type === "check.recorded" && !("redacted" in event) && event.data.code === "D-RETRACT" && "source" in event.data.target && event.data.target.source === "doi:10.1000/dense") as LedgerEvent<"check.recorded">[];
    assert.ok(checks.some(({ data }) => data.verdict === "fail"));
  });

  test("is refused with a reason that says what to do", async () => {
    const check = checkBench();
    await refused("unknown_document", planBundle(project, { document: "nobody" }));
    await refused("unknown_release", planBundle(project, { document: "review", release: "01ARZ3NDEKTSV4RRFFQ69G5FAV" }));
    await refused("wrong_ledger", planBundle(project, {}));
    await refused("wrong_ledger", planBundle(check.project, { document: "review" }));
    await refused("not_built", new Bench().plan());
    const unsigned = releaseBench();
    const started = unsigned.ledger.events.findIndex(({ type }) => type === "release.signed");
    const before = unsigned.ledger.events[started - 1]!;
    await refused("release_not_ready", planBundle({ ...projectOf(unsigned), head: { seq: before.seq, hash: before.hash } }, { document: "review", release: unsigned.release }));
  });

  test("does not show an old build as the draft of today", async () => {
    const bench = draftBench({ noOther: true });
    bench.line("We say one thing more.");
    await refused("not_built", bench.plan(), /changed since the last build/);
    bench.build();
    await bench.plan();
  });

  test("is not made from a ledger or a store with damage", async () => {
    const lines = readFileSync(project.events, "utf8").split("\n");
    const changed = copyOf(project);
    writeFileSync(changed.events, lines.with(5, lines[5]!.replace(/"ts":"2026/, "\"ts\":\"2025")).join("\n"));
    await refused("ledger_corrupt", planBundle(changed, { document: "review" }));
    const short = copyOf(project);
    truncateSync(short.events, statSync(short.events).size - 10);
    await refused("ledger_corrupt", planBundle(short, { document: "review" }));
    await refused("ledger_corrupt", planBundle({ ...project, head: { seq: project.head.seq, hash: sha256("another head") } }, { document: "review" }));
    await refused("ledger_corrupt", planBundle({ ...project, events: join(tempDir(), "events.jsonl") }, { document: "review" }));
    const { excluded: _, files } = await planBundle(project, { document: "review" });
    const blob = files.find(({ path }) => path.startsWith("data/blobs/"))!;
    const lost = copyOf(project);
    rmSync(lost.store.path(blob.sha256));
    assert.ok((await refused("blob_missing", planBundle(lost, { document: "review" }))).items.includes(blob.sha256));
  });

  test("ends when somebody does not want it any more", async () => {
    const stop = new AbortController();
    stop.abort(new Error("enough"));
    await assert.rejects(planBundle(project, { document: "review" }, { signal: stop.signal }), /enough/);
  });

  test("lets others work meanwhile", async () => {
    await assertOthersWork(() => planBundle(project, { document: "review" }));
  });

  test("cannot be put together by hand", async () => {
    const plan = await planBundle(project, { document: "review" });
    const file = join(tempDir(), "x.zip");
    await assert.rejects(writeBundle({ ...plan, files: [] }, file), TypeError);
    assert.throws(() => statSync(file), { code: "ENOENT" });
  });

  test("has a private text only if it was asked for, and says so in the head", async () => {
    const chat = Buffer.from(draft.blobs.get((draft.ledger.events.find(({ type }) => type === "input.received") as LedgerEvent<"input.received">).data.text)).toString();
    const has = async (choice: { chat?: boolean }) => [...contentOf(await draft.bundle({ included: choice })).values()].some((content) => content.includes(chat));
    assert.equal(await has({}), false);
    assert.equal(await has({ chat: true }), true);
    assert.equal(jcs((await draft.plan({ included: { chat: true } })).head).includes("\"chat\":true"), true);
  });
});

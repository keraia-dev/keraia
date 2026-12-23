// SPDX-License-Identifier: AGPL-3.0-only

// Rules of the format for which the corpus of damage has no case of its own.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { BundleProfile, LedgerEvent, VerifyRefusal, VerifyReport } from "@keraia/schema";
import { hashJson, sha256 } from "../../../kernel/src/core/index.ts";
import { verifyBundle } from "../../src/verify/index.ts";
import { KERNEL, PERSON } from "../../../kernel/test/document/support/desk.ts";
import { baseOf, codes, tagsAgain } from "./support/damage.ts";
import { Forgery, assemble, verifyBytes } from "./support/forge.ts";

type Rule = [what: string, expected: string, change: (f: Forgery) => Promise<VerifyReport | VerifyRefusal>, profile?: BundleProfile, on?: Parameters<typeof baseOf>[1]];
const HEAD = "data/ledger/head.json";
const DENSE = "doi:10.1000/dense";
const aboutSnapshot = (event: LedgerEvent<"check.recorded">): boolean => event.data.code === "D-SNAPSHOT-ID";
const turn = ({ data }: LedgerEvent<"check.recorded">, verdict: "pass" | "fail"): void => { const change = data as Record<string, unknown>; change["verdict"] = verdict; if (verdict === "pass") delete change["reason"]; else change["reason"] = "other_work"; };

const RULES: readonly Rule[] = [
  ["an archive without files", "container/not_an_archive breaks", () => verifyBytes(assemble([]))],
  ["a name in a folder that is longer than one may be", "container/unsafe_name breaks", (f) => { const root = f.unpack(); mkdirSync(join(root, "data/document"), { recursive: true }); writeFileSync(join(root, "data/document", "a".repeat(210)), "x"); return verifyBundle(root); }],
  ["a line of a derived file without an end", "container/limit_exceeded breaks", (f) => { f.edit("data/checks.jsonl", (text) => `${text}"${"x".repeat(9 * 2 ** 20)}"\n`); return f.manifests().verify(); }],
  ["an answer of a registry that is nested without end", "container/limit_exceeded breaks", (f) => {
    const { fetch } = f.one("check.recorded", ({ data }) => data.code === "D-ID" && data.verdict === "pass").data.responses![0]!;
    if ("body" in fetch) f.exchange(fetch.body!, `${"[".repeat(5000)}${"]".repeat(5000)}`);
    return f.history().verify();
  }, "check-bib"],
  ["another version of BagIt", "manifest/bad_tag_file breaks", (f) => { tagsAgain(f, "bagit.txt", (text) => text.replace("1.0", "0.97")); return f.verify(); }],
  ["a ledger without a line", "chain/bad_line breaks", (f) => { f.files.set("data/ledger/events.jsonl", new Uint8Array()); return f.manifests().verify(); }],
  ["a head that is no head", "chain/wrong_head breaks", (f) => { f.write(HEAD, "{}"); return f.manifests().verify(); }],
  ["a head that is written with spaces", "chain/wrong_head breaks", (f) => { f.edit(HEAD, (text) => JSON.stringify(JSON.parse(text), null, 1)); return f.manifests().verify(); }],
  ["a project that calls itself a check", "chain/wrong_document breaks", (f) => { f.one("project.initialized").data.kind = "check-bib"; return f.chain().verify(); }],
  ["a ledger that begins twice", "chain/wrong_document breaks", (f) => { const { actor, data } = f.one("project.initialized"); f.insert(f.items[4]!, { type: "project.initialized", actor, data }); return f.chain().verify(); }],
  ["one document under two IDs", "chain/wrong_document breaks", (f) => { for (const event of f.items as LedgerEvent[]) if ("session" in event && event.session === f.last("session.started").session) event.doc = "e".repeat(32); return f.chain().verify(); }, "draft", "after"],
  ["settings that are not those of their hash", "chain/wrong_hash breaks", (f) => { f.one("policy.recorded").data.policy.human.sample_size = 0; return f.chain().verify(); }],
  ["a ledger that ends inside of a command", "chain/broken_command breaks", (f) => { f.items.pop(); return f.chain({ keepCommands: true }).verify(); }, "release"],
  ["a private text without its salt", "blobs/wrong_blob breaks", (f) => { const { data } = f.one("input.received"); const bytes = Buffer.from("short"); f.blobs.set(sha256(bytes), bytes); data.text = { ...data.text, sha256: sha256(bytes) }; return f.history().verify(); }, "draft", "chat"],
  ["a file that the ledger does not give, under a name that a bundle may have", "derived/file_differs breaks", (f) => { f.write("data/document/another.tex", "mine"); return f.manifests().verify(); }],
  ["an answer that belongs to no question", "registries/check_differs breaks", (f) => { f.one("check.recorded", ({ data }) => data.code === "D-ID" && data.verdict === "pass").data.responses![0]!.fetch.url = "https://example.org/anything"; return f.history().verify(); }],
  ["a page that is not the one that was fetched", "registries/check_differs breaks", (f) => { turn(f.last("check.recorded", ({ data }) => data.code === "D-WEB-ID"), "fail"); return f.history().verify(); }],
  ["a file that is another paper", "registries/check_differs breaks", (f) => { turn(f.one("check.recorded", (event) => aboutSnapshot(event) && "source" in event.data.target && event.data.target.source === DENSE), "fail"); return f.history().verify(); }],
  ["a file of a build that is said to have the text of a source", "document/build_differs breaks", (f) => f.history({ patch: (event) => {
    if (event.type === "document.built") for (const file of event.data.files) if (file.path === "review.bib") file.content = { sha256: file.content.sha256, class: "source_text", sources: [DENSE] };
  } }).verify()],
  ["a check of a claim by a later rule", "claims/other_algorithm opens", (f) => { f.one("check.recorded", ({ data }) => data.code === "D-NUM" && data.verdict === "pass").data.algorithm = "D-NUM@9"; return f.history().verify(); }],
  ["a handle that stands for two things", "claims/content_differs breaks", (f) => {
    const [first, second] = f.all("handle.issued", ({ data }) => data.handle.startsWith("e:"));
    f.insert(f.last("session.ended"), { type: "handle.issued", actor: KERNEL, session: second!.session!, doc: second!.doc, data: { handle: first!.data.handle, target: second!.data.target } });
    return f.chain().verify();
  }],
  ["a claim that is made twice", "claims/content_differs breaks", (f) => { const { type, actor, session, doc, data } = f.one("claim.asserted"); f.insert(f.last("session.ended"), { type, actor, session: session!, doc, data }); return f.chain().verify(); }],
  ["an audit that ended and never began", "statistics/counts_differ breaks", (f) => { f.remove(f.one("audit.started")); return f.chain().verify(); }],
  ["labels by a later rule", "labels/other_algorithm opens", (f) => { f.last("document.built").data.algorithms["label"] = "label@9"; return f.chain().verify(); }],
  ["files by a later program", "document/other_algorithm opens", (f) => { f.last("document.built").data.algorithms["latex"] = "latex@9"; return f.chain().verify(); }],
  ["a signature without a look at the conditions", "release/gate_not_ready breaks", (f) => { f.remove(...f.all("release.gated")); return f.history().verify(); }, "release"],
  ["a claim that a person decided about before it was there", "labels/decision_not_valid breaks", (f) => { const { data, doc } = f.last("human.decided", (event) => event.data.decision === "sign"); if (data.decision === "sign") f.insert(f.one("plan.recorded"), { type: "human.decided", actor: PERSON, doc, data: { ...data, on: hashJson("nothing") } }); return f.chain().verify(); }],
];

/** A file of a person with one result about it, for which nobody was asked. */
function unknownFile(f: Forgery, code: "D-ID" | "D-RETRACT", said: { verdict: "pass" } | { verdict: "fail" | "inconclusive"; reason: "not_found" | "offline" | "ambiguous_match" }): Promise<VerifyReport | VerifyRefusal> {
  const [work, source] = [f.one("source.registered", ({ data }) => data.source === DENSE), `file:sha256:${"7".repeat(64)}` as const];
  f.insert(work, { type: "source.registered", actor: KERNEL, doc: null, data: { ...work.data, source, aliases: [], cslOrigin: "user-provided", via: "library", responses: [] } });
  f.insert(work, { type: "check.recorded", actor: KERNEL, doc: null, data: { check: "01KF0000000000000000000F00", target: { source }, code, algorithm: `${code}@1`, inputs: [], flags: [], responses: [], ...said } });
  return f.history().verify();
}

describe("a file that nobody could identify", () => {
  test("has no result that a registry could give: it neither passes nor fails", async () => {
    const codesOf = async (...given: Parameters<typeof unknownFile> extends [unknown, ...infer Rest] ? Rest : never) => codes(await unknownFile(new Forgery(await baseOf("draft")), ...given)).filter((code) => code.startsWith("registries/"));
    const before = codes(await new Forgery(await baseOf("draft")).verify()).filter((code) => code.startsWith("registries/"));
    for (const code of ["D-ID", "D-RETRACT"] as const) {
      for (const reason of ["offline", "ambiguous_match"] as const) assert.deepEqual(await codesOf(code, { verdict: "inconclusive", reason }), before);
      for (const said of [{ verdict: "pass" }, { verdict: "fail", reason: "not_found" }] as const) assert.ok((await codesOf(code, said)).includes("registries/check_differs breaks"), JSON.stringify(said));
    }
  });
});

describe("a verifier also notices", () => {
  for (const [what, expected, change, profile = "draft", on] of RULES) test(what, async () => {
    const answer = await change(new Forgery(await baseOf(profile, on)));
    assert.notEqual(answer.exit, 3, JSON.stringify(answer));
    assert.ok(codes(answer).includes(expected), `${codes(answer).join(", ") || "nothing"}\n${answer.exit === 3 ? "" : JSON.stringify(answer.findings.slice(0, 4), null, 1)}`);
    assert.equal(answer.exit === 1, codes(answer).some((code) => code.endsWith("breaks")));
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { globSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { BUNDLE_FORMATS, DERIVED_FILES, DamageCorpus, FINDINGS, GUARANTEES, VERIFY_STEPS, check } from "@keraia/schema";
import { canReadConstants, conformance } from "../../scripts/conformance/index.ts";
import { interval, residual } from "../../scripts/conformance/reference.ts";

const root = join(import.meta.dirname, "../../../..");
const read = (path: string): string => readFileSync(join(root, path), "utf8");
const files = await conformance();
const corpus = JSON.parse(read("conformance/damage.json")) as DamageCorpus;
const document = read("docs/bundle-format.md");

describe("the conformance files", () => {
  test("are byte for byte what the kernel computes today", () => {
    for (const [path, content] of files) {
      const kept = readFileSync(join(root, "conformance", path));
      // Not `deepEqual`: its message would print megabytes.
      assert.ok(kept.equals(content), `conformance/${path} differs from what the kernel computes. Is a published result supposed to change? If not, the kernel is wrong. If so: node packages/audit/scripts/conformance.ts`);
    }
  });

  test("have nothing that no program and no person maintains", () => {
    const found = ["", "tables", "vectors"].flatMap((folder) => readdirSync(join(root, "conformance", folder), { withFileTypes: true }).filter((entry) => !entry.isDirectory()).map(({ name }) => (folder ? `${folder}/${name}` : name)));
    assert.deepEqual(found.sort(), [...new Set([...files.keys(), "tables/constants.json", "README.md", "damage.json"])].sort());
    const guide = read("conformance/README.md");
    for (const path of files.keys()) assert.ok(guide.includes(`\`${path.split("/")[1]}\``), `README.md does not explain ${path}`);
  });

  test("hold the constants where the runtime can read them", { skip: !canReadConstants }, () => assert.ok(files.has("tables/constants.json")));
});

describe("the corpus of damage", () => {
  test("has the form of its schema, and every ID stands for one case", () => {
    const result = check(DamageCorpus, corpus);
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(new Set(corpus.cases.map(({ id }) => id)).size, corpus.cases.length);
  });

  test("expects only findings that exist, and says what a success means", () => {
    for (const { id, expect: { exit, step, code }, noticedBy } of corpus.cases) {
      assert.equal(step === undefined, code === undefined, id);
      if (step) assert.ok((FINDINGS[step] as readonly string[]).includes(code!), `${id}: ${step} has no ${code}`);
      if (exit === 1) assert.ok(step, `${id}: a break needs a finding`);
      // Whoever reads that a forgery passes has to read as well who notices it.
      if (exit === 0 || exit === 2) assert.ok(noticedBy, `${id}: noticed by whom?`);
      else assert.equal(noticedBy, undefined, id);
    }
  });

  test("has a case for every finding of a verifier that works offline and without options", () => {
    const expected = new Set(corpus.cases.map(({ expect: { step, code } }) => `${step} ${code}`));
    // The first always comes with others, the second depends on the program that verifies.
    const elsewhere = new Set(["redaction hidden_events", "report other_renderer", "labels other_algorithm", "claims other_algorithm", "document other_algorithm", "document text_missing", "registries response_missing"]);
    const missing = VERIFY_STEPS.filter((step) => step !== "input" && step !== "online").flatMap((step) => FINDINGS[step].map((code) => `${step} ${code}`)).filter((finding) => !expected.has(finding) && !elsewhere.has(finding));
    assert.deepEqual(missing, []);
  });

  test("contains the bundle that was written anew from beginning to end, and that passes", () => {
    const rewritten = corpus.cases.find(({ id }) => id === "LIMIT-01");
    assert.deepEqual([rewritten?.sealed, rewritten?.expect, rewritten?.noticedBy], ["history", { exit: 0 }, ["earlier_digest", "a_person"]]);
  });
});

describe("docs/bundle-format.md", () => {
  test("names every step, finding, version and derived file that the schemas have", () => {
    const table = document.slice(document.indexOf("### 9.3"), document.indexOf("### 9.4"));
    const release = document.slice(document.indexOf("### 8.2"), document.indexOf("### 8.7"));
    for (const step of VERIFY_STEPS) {
      assert.ok(document.includes(`| \`${step}\` |`), step);
      for (const code of FINDINGS[step]) assert.ok((step === "release" ? release : table).includes(`\`${code}\``), `${step} ${code}`);
    }
    for (const version of Object.values(BUNDLE_FORMATS)) assert.ok(document.includes(`\`${version}\``), version);
    for (const [name, types] of Object.entries(DERIVED_FILES)) assert.ok(document.includes(`| \`${name}\` | ${types.map((type) => `\`${type}\``).join(", ")} |`), name);
    for (const { id, kind } of GUARANTEES) if (kind === "claim") assert.ok(document.includes(`| ${id} `), id);
  });

  test("refers only to constants that the table has", () => {
    const constants = Object.entries(JSON.parse(read("conformance/tables/constants.json")) as Record<string, Record<string, unknown>>);
    const known = new Set(constants.flatMap(([module, values]) => Object.keys(values).map((name) => `${module.split(".").at(-1)}.${name}`)));
    for (const annex of ["claims", "registries", "build"]) {
      const named = [...read(`docs/bundle-format/${annex}.md`).matchAll(/`(?:document\.|registry\.)?([a-z]+\.[A-Z][A-Z_]+)`/g)].map(([, name]) => name!);
      assert.ok(named.length > 0, annex);
      assert.deepEqual([...new Set(named)].filter((name) => !known.has(name)), [], annex);
    }
  });

  test("uses no code that no schema has", () => {
    // The reason of a step behind a broken one, and fields of the answers of registries.
    const elsewhere = new Set("not_reached archive_location external_id is_pulled is_retracted publication_year raw_author_name source_type".split(" "));
    const schemas = globSync("schema/**/*.json", { cwd: root }).map(read).join("\n");
    for (const path of ["docs/bundle-format.md", ...["claims", "registries", "build"].map((name) => `docs/bundle-format/${name}.md`)]) {
      const codes = new Set([...read(path).matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map(([, code]) => code!));
      assert.deepEqual([...codes].filter((code) => !elsewhere.has(code) && !schemas.includes(`"${code}"`)), [], path);
    }
  });

  test("refers only to files that are there", () => {
    const annexes = readdirSync(join(root, "docs/bundle-format")).map((name) => `docs/bundle-format/${name}`);
    for (const path of ["docs/bundle-format.md", ...annexes]) {
      for (const [, name] of read(path).matchAll(/`((?:conformance|schema)\/[\w./-]+\.\w+)`/g)) assert.doesNotThrow(() => read(name!), `${path} refers to ${name}`);
      for (const [, name] of read(path).matchAll(/\]\(([\w./-]+\.\w+)\)/g)) assert.doesNotThrow(() => read(join(path, "..", name!)), `${path} refers to ${name}`);
    }
  });
});

describe("intervals and bounds", () => {
  /** Another way to the same number: floating point instead of integers. Good enough to tell one step from the next. */
  const atMost = (seen: number, total: number, share: number): number => {
    // Logarithms, because 0.0003 to the power of 200 is 0 for a computer.
    let [term, sum] = [total * Math.log(1 - share), 0];
    for (let i = 0; i <= seen; i++) { sum += Math.exp(term); term += Math.log(((total - i) / (i + 1)) * (share / (1 - share))); }
    return sum;
  };

  test("are the last step that the definition allows", () => {
    for (const [seen, total] of [[0, 30], [3, 30], [16, 20], [45, 59], [199, 200]] as const) {
      const bound = Number(residual(seen, total));
      const { low, high } = interval(seen, total);
      for (const [x, step, tail] of [[seen, bound, 0.05], [seen, Number(high), 0.025], [total - seen, 1 - Number(low), 0.025]] as const) {
        if (x === total) { assert.equal(step, 1); continue; }
        assert.ok(atMost(x, total, step) <= tail + 1e-9, `${seen}/${total}: ${step} is too small`);
        assert.ok(atMost(x, total, step - 0.0001) > tail - 1e-9, `${seen}/${total}: ${step} is not the smallest`);
      }
    }
  });

  test("give no bound without data, and never a share of 0 for a perfect result", () => {
    assert.deepEqual([interval(0, 0), interval(10, 10), residual(0, 30)], [{ low: "0.0000", high: "1.0000" }, { low: "0.6915", high: "1.0000" }, "0.0951"]);
  });
});

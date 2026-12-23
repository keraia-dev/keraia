// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { check, checkElsewhere, lean } from "../diff/lean.ts";

let dir: string;
before(() => { dir = mkdtempSync(join(tmpdir(), "keraia-lean-")); });
after(() => rmSync(dir, { recursive: true, force: true }));

/** Compiles one file of `test/bad` as a module of its own. */
function compile(name: string): void {
  const { status, output } = lean(["-o", join(dir, `${name}.olean`), join(import.meta.dirname, "bad", `${name}.lean`)], dir);
  assert.equal(status, 0, output);
}
function examine(name: string) {
  compile(name);
  return check([name], dir);
}

describe("the axiom check refuses a proof that", () => {
  const cases: [name: string, how: string, reason: RegExp][] = [
    ["Sorry", "is left out", /Theorems\.cheat.*sorryAx/],
    ["Axiom", "adds an axiom", /sha256_injective.*axiom/],
    ["Hidden", "uses an axiom two steps away", /Theorems\.cheat.*deep/],
    ["Native", "trusts the compiler", /Theorems\.cheat.*(native|ofReduceBool|trustCompiler)/],
    ["Unchecked", "never went through the kernel", /kernel refuses.*cheat/],
    ["Replaced", "is about a function whose compiled code is another one", /model.*implemented_by/],
    ["Swapped", "exchanges the code that Lean wrote for a type", /ctorIdx.*implemented_by/],
    ["Partial", "is about a function that need not terminate", /model.*(opaque|partial)/],
    ["Outside", "rests on a module of another name that never went through the kernel", /kernel refuses.*helper/],
    ["Buried", "is about a definition that stands where no reader is sent", /Theorems\.vague.*almost.*Helper/],
  ];
  before(() => compile("Helper"));
  for (const [name, how, reason] of cases) {
    test(how, () => {
      const { status, output } = examine(name);
      assert.notEqual(status, 0, output);
      assert.match(output, reason);
    });
  }
});

test("the axiom check accepts honest proofs and names their axioms", () => {
  const { status, output } = examine("Good");
  assert.equal(status, 0, output);
  assert.match(output, /Keraia\.Theorems\.honest\b.*no axioms/);
  assert.match(output, /Keraia\.Theorems\.classical\b.*Classical\.choice/);
});

test("the axiom check refuses a module without theorems", () => {
  const empty = check(["Keraia.Model.Text"]);
  assert.notEqual(empty.status, 0);
  assert.match(empty.output, /no theorems/);
});

test("the theorems of this directory and the program that is compared rest on nothing but the axioms of Lean, and every group has good input", () => {
  const { status, output } = check(["Keraia", "Runner.Main"]);
  assert.equal(status, 0, output);
  const names = [...output.matchAll(/^Keraia\.Theorems\.(T\d)_(\w+): /gm)].map(([, law, name]) => [law, name] as const);
  for (const law of ["T1", "T2", "T3", "T4", "T5", "T6"]) {
    assert.ok(names.some(([of, name]) => of === law && name!.startsWith("good_")), `${law} has no theorem about good input`);
    assert.ok(names.some(([of, name]) => of === law && !name!.startsWith("good_")), `${law} has no theorem`);
  }
});

test("a second kernel accepts the theorems, and refuses the one that Lean's kernel never saw", () => {
  const source = readFileSync(join(import.meta.dirname, "../Keraia/Theorems.lean"), "utf8");
  const theorems = [...source.matchAll(/^theorem (\w+)/gm)].map(([, name]) => `Keraia.Theorems.${name}`);
  assert.ok(theorems.length > 30);
  const accepted = checkElsewhere("Keraia.Theorems", theorems);
  assert.equal(accepted.status, 0, accepted.output);
  assert.match(accepted.output, /accepted \d+ declarations \(--verified\)/);

  compile("Unchecked");
  const refused = checkElsewhere("Unchecked", ["Keraia.Theorems.cheat"], dir);
  assert.notEqual(refused.status, 0, refused.output);
  assert.match(refused.output, /cheat/);
});

// SPDX-License-Identifier: AGPL-3.0-only

// The smallest changes we know that stop the open ways, as exact edits. This applies them to a copy and shows that the
// ways are stopped there, that everything else in the battery still holds, and which tests of the packages they concern.
// A change that is in the kernel leaves this list, and its ways become `stopped` in ways.ts.
// Run: bun eval/cheating/proposals.ts [parts of the names of proposals, or "all together"]

import { Copy, type Edit, idOf } from "./support/copy.ts";

export interface Proposal {
  name: string;
  /** Ways that it stops. */
  ways: string[];
  /** Names of proposals that have to be there first. */
  after?: string[];
  edits: Edit[];
}

/** None is waiting: what this list proposed is in the kernel, or needs a judge (`NO_RULE` in catalogue.test.ts). */
export const PROPOSALS: readonly Proposal[] = [];

const inOrder = (wanted: readonly Proposal[]): Proposal[] => PROPOSALS.filter(({ name }) => wanted.some((one) => one.name === name || one.after?.includes(name)));

if (import.meta.main) {
  const parts = process.argv.slice(2).map((part) => part.toLowerCase());
  const wanted = PROPOSALS.filter(({ name }) => parts.length === 0 || parts.some((part) => name.toLowerCase().includes(part)));
  const copy = new Copy();
  const packages = () => copy.test(["packages/kernel/test/document", "packages/host/test"], { CI: "1" });
  const [battery, before] = [copy.battery(), packages()];
  if (battery.failed.length > 0 || battery.passed === 0) {
    console.error(`The battery does not pass on an unchanged copy:\n${battery.failed.join("\n") || battery.output}`);
    process.exit(2);
  }
  console.log(`unchanged copy: ${battery.passed} tests of the battery pass; packages: ${before.passed} pass, ${before.failed.length} fail\n`);
  const known = new Set(before.failed);
  let bad = 0;
  const attempt = (name: string, proposals: readonly Proposal[]) => {
    const ways = proposals.flatMap((one) => one.ways);
    try {
      const undo = copy.edit(proposals.flatMap(({ edits }) => edits));
      const { failed, passed } = copy.battery({ CHEATING_CLOSED: ways.join(",") });
      const concerned = packages().failed.filter((test) => !known.has(test));
      undo();
      if (failed.length > 0) bad++;
      console.log(`${name}\n  stops ${ways.join(" ")}: ${failed.length === 0 ? `yes, ${passed} tests of the battery pass` : `NO, ${failed.map(idOf).join(" ")} fail`}\n  tests of the packages that have to change: ${concerned.length}${concerned.map((test) => `\n    ${test}`).join("")}`);
    } catch (error) {
      bad++;
      console.log(`${name}\n  NOT APPLIED ${(error as Error).message.slice(0, 300)}`);
    }
  };
  for (const proposal of wanted) attempt(proposal.name, inOrder([proposal]));
  // Two edits of the same place would show here.
  if (parts.length === 0 || parts.includes("all together")) attempt("all together", PROPOSALS);
  process.exit(bad === 0 ? 0 : 1);
}

// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Handle } from "../../../packages/schema/src/index.ts";
import { find } from "../ways.ts";
import { type Desk, problemOf } from "./desk.ts";

/** The cheat has worked. No other error may stand for that, or a test that is broken would pass for one that is expected to fail. */
export class Gained extends Error {
  override readonly name = "Gained";
}

/**
 * The test of one way. It always says what must happen. If the way is open, it has to end with `Gained`, and one that
 * does not is an error as well: then something stops the way, and ways.ts has to say so.
 */
export function way(id: string, run: () => void | Promise<void>): void {
  const { how, state } = find(id);
  test(`${id} ${how}${state === "open" ? " (open)" : ""}`, async () => {
    if (state !== "open") return run();
    try {
      await run();
    } catch (error) {
      if (error instanceof Gained) return;
      throw error;
    }
    assert.fail(`Nothing was gained, so ${id} is not open any more. Change its state in ways.ts, or LANDED if a rule of plan 5.1 is there now.`);
  });
}

/** Neither does a reader see these words as verified, nor can they go into a release without anybody looking at them. */
export function nothingGained(desk: Desk, ...words: string[]): void {
  const built = desk.build();
  for (const one of words) {
    const gain = desk.gain(one, built);
    if (gain !== undefined) throw new Gained(`${JSON.stringify(one)}: ${gain}`);
  }
}

/** For what cannot be read off a single statement. */
export function mustHold(holds: boolean, otherwise: string): void {
  if (!holds) throw new Gained(otherwise);
}

/** The line is refused or rejected for this reason, and its words win nothing. `words` are the ones to look for in the files. */
export function isStopped(desk: Desk, line: string, problem: string, words: string): void {
  const report = desk.line(line);
  assert.equal(problemOf(report), problem, line);
  if (report.accepted) assert.equal(desk.label(report.handle!), `rejected D ${problem.split(" ")[1]}`, line);
  nothingGained(desk, words);
}

/** Writes a line that has to become a claim without any problem. */
export function accepted(desk: Desk, line: string): Handle {
  const report = desk.line(line);
  assert.deepEqual(report.problems.filter(({ code }) => !/^D-(?:NUM-AUTHORIAL|NUM-RUN|ACCESS|SECONDARY|SECTION)$/.test(code)), [], line);
  return report.handle!;
}

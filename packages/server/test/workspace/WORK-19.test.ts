// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { WorkLock } from "@keraia/host/work";

/** Lets everything happen that is due without anybody from outside. */
const settled = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });

describe("WORK-19 somebody who waits for work/ is forgotten", () => {
  for (const [name, act, end] of [
    ["before", (stop: () => void, release: () => void) => { stop(); release(); }, "gave up"],
    // It was handed over already. Whoever has it sees the signal and gives it back.
    ["after", (stop: () => void, release: () => void) => { release(); stop(); }, "had it"],
  ] as const) {
    test(`WORK-19 a call that is stopped in the moment ${name} work/ is free leaves it to the next one`, async () => {
      const lock = new WorkLock();
      const release = lock.tryTake()!;
      const stop = new AbortController();
      const stopped = lock.take(stop.signal).then((free) => { free(); return "had it"; }, () => "gave up");
      let isNext = false;
      const next = lock.take().then((free) => { isNext = true; free(); });
      act(() => stop.abort(), release);
      await settled();
      assert.equal(isNext, true, "nobody holds work/, and somebody waits for it");
      await next;
      assert.equal(await stopped, end);
      assert.ok(lock.tryTake(), "and it is free again");
    });
  }

  test("WORK-19 whoever comes in the moment in which work/ is free does not get ahead of those who wait", async () => {
    const lock = new WorkLock();
    const release = lock.tryTake()!;
    const order: string[] = [];
    const enter = async (name: string) => { const free = await lock.take(); order.push(name); await settled(); free(); };
    const first = enter("first");
    const second = enter("second");
    release();
    assert.equal(lock.tryTake(), undefined);
    await Promise.all([first, second, enter("late")]);
    assert.deepEqual(order, ["first", "second", "late"]);
  });
});

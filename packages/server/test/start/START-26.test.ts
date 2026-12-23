// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { cpSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { STALL_MS, follow } from "../../../cli/src/serve/watch.ts";
import { askHealth, publishedServer } from "../../src/client/index.ts";
import { cursorOf } from "../../src/ports/index.ts";
import { TestClient } from "../support/client.ts";
import { knowLedger, newProject } from "../support/project.ts";
import { PATIENT, begin, canonical, clientOf, eventsIn, launch, scratch } from "./support.ts";

const add = { body: { add: ["x"] } };

describe("START-26 the socket belongs to another project", () => {
  test("START-26 health names the project, its canonical root and the instance, and a copy has the same project with another root", async () => {
    const root = canonical(newProject());
    const copy = join(scratch(), "p");
    cpSync(root, copy, { recursive: true });
    knowLedger(copy);
    const [a, b] = [await begin(root), await begin(copy)];
    const [ofA, ofB] = [(await clientOf(a).call("getHealth")).ok(), (await clientOf(b).call("getHealth")).ok()];
    assert.deepEqual([ofA.project!.root, ofB.project!.root], [root, copy]);
    assert.deepEqual([ofA.project!.project, ofB.project!.project], [eventsIn(root)[0]!.id, eventsIn(root)[0]!.id]);
    assert.notEqual(ofA.instance, ofB.instance);
  });

  test("START-26 a decision made with the cursor of A is refused by the server of B, and both ledgers stay as they are", async () => {
    const [rootA, rootB] = [canonical(newProject()), canonical(newProject())];
    const [a, b] = [await begin(rootA), await begin(rootB)];
    // Under another name, so that no kept connection leads to A later.
    const alias = join(scratch(), "a");
    symlinkSync(rootA, alias);
    (await new TestClient(join(alias, ".keraia/run/server.sock"), cursorOf(a.records.history.head)).call("changeGlossary", add)).ok();
    assert.equal((await askHealth(a.socket))?.instance, a.about.instance);
    const seen = cursorOf(eventsIn(rootA).at(-1)!);
    const before = [eventsIn(rootA).length, eventsIn(rootB).length];
    // What a client of A holds after A's runtime folder was replaced by a link to that of B.
    renameSync(join(rootA, ".keraia/run"), join(rootA, ".keraia/run-old"));
    symlinkSync(join(rootB, ".keraia/run"), join(rootA, ".keraia/run"));
    const health = await askHealth(join(rootA, ".keraia/run/server.sock"));
    assert.deepEqual([health?.instance, health?.project?.root], [b.about.instance, rootB]);
    (await new TestClient(join(rootA, ".keraia/run/server.sock"), seen).call("changeGlossary", add)).refused("history_diverged");
    assert.deepEqual([eventsIn(rootA).length, eventsIn(rootB).length], before);
    rmSync(join(rootA, ".keraia/run"));
    renameSync(join(rootA, ".keraia/run-old"), join(rootA, ".keraia/run"));
  });

  test("START-26 the launcher does not take the server of another folder for its own", async () => {
    const [rootA, rootB] = [canonical(newProject()), canonical(newProject())];
    const server = await begin(rootB);
    cpSync(join(rootB, ".keraia/run/server.json"), join(rootA, ".keraia/run/server.json"));
    assert.equal(publishedServer(rootA)!.instance, server.about.instance);
    assert.equal(await follow(rootA, process.pid, () => false, 200), "silent");
    assert.deepEqual(await follow(rootB, process.pid, () => false, 200), { instance: server.about.instance });
    assert.equal(STALL_MS, 30_000);
  });

  test("START-26 after the folder was moved under a running server, a new one serves the new place", PATIENT, async () => {
    const root = canonical(newProject());
    const first = await launch(root);
    assert.ok(first.ok);
    const moved = join(scratch(), "p");
    renameSync(root, moved);
    const second = await launch(moved);
    assert.ok(second.ok && second.instance !== first.instance, JSON.stringify(second));
    assert.equal((await askHealth(publishedServer(moved)!.socket))?.project?.root, moved);
  });
});

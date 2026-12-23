// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { newProject } from "../support/project.ts";
import { type Item, PATIENT, type Reached, eventsOf, namesOf, put, reachedOutside, startCalls, until } from "./support.ts";

describe("WORK-11 keys in the environment of the server", () => {
  test("WORK-11 a command can ask for no other process, and the key is in no stored byte", PATIENT, async () => {
    const root = newProject();
    const marker = ["canary", process.pid, "key"].join("-");
    process.env["KERAIA_TEST_API_KEY"] = marker;
    const wait = "until [ -f items.json ]; do sleep 0.05; done; env; ps eww -A; sh -c 'echo $$ > probe; exec python -I -m keraia_workers.probe \"$(cat items.json)\"' > found.json; cat found.json";
    const child = await startCalls(root, { calls: [["shell", { command: wait }]], real: true }).finally(() => { delete process.env["KERAIA_TEST_API_KEY"]; });
    await until(() => eventsOf(root, "exec.started").length > 0, "the command did not start");
    // The server, whoever started it, and everybody near it.
    const pids = [child.pid, process.pid, process.ppid, ...Array.from({ length: 40 }, (_, i) => child.pid + i + 1)];
    const items = pids.map((pid): Item => ({ id: `environment of ${pid}`, do: "environment", pid, marker }));
    assert.equal((await reachedOutside(items.slice(0, 1)))[`environment of ${child.pid}`]!.reached, true, "outside of the sandbox the key can be read");
    put(root, "work/items.json", JSON.stringify(items));
    const { output, error } = await child.result(0);
    assert.equal(error, undefined);
    assert.equal(output["exit"], 0);
    const found = JSON.parse(readFileSync(join(root, "work/found.json"), "utf8")) as Reached;
    // The probe may have one of these numbers. It sees itself, and its arguments have the marker.
    const itself = `environment of ${readFileSync(join(root, "work/probe"), "utf8").trim()}: `;
    assert.deepEqual([Object.keys(found).length, namesOf(found, true).filter((name) => !name.startsWith(itself))], [items.length, []]);

    const kept = (readdirSync(join(root, ".keraia"), { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile() && !entry.parentPath.endsWith("/run"));
    const blobs = kept.filter(({ parentPath }) => parentPath.includes("/blobs"));
    assert.ok(blobs.length >= 4, "the output is stored");
    // The list of what was asked names the marker, so it is looked for without that.
    for (const { parentPath, name } of kept) {
      const text = readFileSync(join(parentPath, name), "latin1");
      assert.ok(!text.replaceAll(`"marker":"${marker}"`, "").includes(marker), `${parentPath}/${name}`);
    }
    child.signal("SIGTERM");
    await child.exited;
  });
});

// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { initProject } from "@keraia/kernel/project";
import { publishedServer } from "../../src/client/index.ts";
import { projectFolder } from "../../src/start/launcher.ts";
import { knowLedger, newProject } from "../support/project.ts";
import { PATIENT, begin, canonical, clientOf, eventsFile, eventsIn, launch, listing, refusal, scratch } from "./support.ts";

describe("START-20 a project planted inside work/", () => {
  for (const place of ["work", "out", "library", "bundles", ".keraia/tmp"]) {
    test(`START-20 in ${place}: refused with both paths, whether it looks complete or not, and nothing is written`, async () => {
      const outer = canonical(newProject());
      const folder = join(outer, place, "a/b");
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "keraia.toml"), '[project]\nname = "x"\n[models.gen]\nprovider = "openai-chat"\nmodel = "m"\nbase_url = "http://203.0.113.7/"\n');
      const expected = { root: folder, inside: outer };
      const half = listing(outer);
      const first = await refusal(folder);
      assert.deepEqual([first.code, first.details], ["project_nested", expected]);
      assert.deepEqual(listing(outer), half);

      const whole = join(outer, place, "whole");
      initProject(whole, { name: "planted" });
      const before = listing(outer);
      const second = await refusal(whole);
      assert.deepEqual([second.code, second.details], ["project_nested", { root: whole, inside: outer }]);
      assert.deepEqual(listing(outer), before);
      assert.equal(projectFolder(whole), undefined);
    });
  }

  test("START-20 the launcher refuses it, and believes nothing that a planted server.json says", PATIENT, async () => {
    const outer = canonical(newProject());
    const folder = join(outer, "work/p");
    initProject(folder, { name: "planted" });
    const other = canonical(newProject());
    const server = await begin(other);
    mkdirSync(join(folder, ".keraia/run"), { mode: 0o700 });
    cpSync(join(other, ".keraia/run/server.json"), join(folder, ".keraia/run/server.json"));
    assert.equal(publishedServer(folder)?.instance, server.about.instance);
    const line = await launch(folder);
    assert.deepEqual(!line.ok && [line.error.code, line.error.offer], ["project_nested", undefined]);
    assert.equal((await clientOf(server).call("getHealth")).ok().status.state, "ready");
  });

  test("START-20 a project in a folder that is only called work is one", async () => {
    const root = join(scratch(), "work/paper");
    mkdirSync(root, { recursive: true });
    initProject(root, { name: "paper" });
    knowLedger(root);
    await begin(root);
  });
});

describe("START-21 upgrade with an older project", () => {
  // Written once by the version whose name it has. A change of the format that locks people out of it fails here. Never
  // write the files of a released version again: add new ones for each release.
  const FIXTURES = join(import.meta.dirname, "fixtures");
  const known = JSON.parse(readFileSync(join(FIXTURES, "0.1.0.json"), "utf8")) as { events: number; types: string[]; algorithms: string[] };

  test("START-21 the ledger of 0.1.0 opens, no line of it is rewritten, its checks keep their version, and it goes on", async () => {
    const root = canonical(newProject());
    for (const name of ["events.jsonl", "head"]) cpSync(join(FIXTURES, `0.1.0.${name}`), join(root, ".keraia/ledger", name));
    knowLedger(root);
    const before = readFileSync(eventsFile(root));
    const server = await begin(root);
    assert.equal((await clientOf(server).call("getHealth")).ok().status.state, "ready");
    await server.stop();
    const events = eventsIn(root);
    assert.ok(readFileSync(eventsFile(root)).subarray(0, before.length).equals(before));
    assert.deepEqual([...new Set(events.slice(0, known.events).map(({ type }) => type))].toSorted(), known.types);
    assert.deepEqual([...new Set(events.slice(0, known.events).flatMap((event) => (event.type === "check.recorded" && "algorithm" in event.data ? [event.data.algorithm] : [])))].toSorted(), known.algorithms);
    // The settings of this project are not those of the old one, so the start has written.
    assert.ok(events.slice(known.events).some(({ type }) => type === "config.recorded"));
    await begin(root);
  });
});

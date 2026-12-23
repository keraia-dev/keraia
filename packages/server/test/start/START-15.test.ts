// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { linkSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { initProject } from "@keraia/kernel/project";
import { publishedServer } from "../../src/client/index.ts";
import { serverOf } from "../../src/start/launcher.ts";
import { knowLedger, newProject } from "../support/project.ts";
import { KERAIA, PATIENT, begin, canonical, clientOf, endLater, launch, listing, refusal, scratch, told } from "./support.ts";

const ON_MAC_DISK = { skip: process.platform === "darwin" ? false : "names of macOS", ...PATIENT };

// `realpath` of Node keeps /System/Volumes/Data, that of Bun does not (measured with Node 26.12.1 and Bun 1.4.4). Every program
// that canonicalises a project runs on Bun; if that changes, this has to be done with Node, too.
describe("START-15 the same project under another spelling of its path", () => {
  test("START-15 a link, other letter case, another normal form and the path of the data volume lead to one server", ON_MAC_DISK, async () => {
    const folder = scratch();
    // One letter in its composed form; the volume treats both forms as the same name.
    const root = join(folder, "Projekt-\u00fc");
    mkdirSync(root);
    initProject(root, { name: "test" });
    knowLedger(root);
    const link = join(scratch(), "link");
    symlinkSync(root, link);
    const spellings = [link, join(folder, "PROJEKT-\u00dc"), join(folder, "Projekt-u\u0308"), `/System/Volumes/Data${root}`, `${root}/../Projekt-\u00fc/`];
    const home = canonical(root);

    for (const spelling of [root, ...spellings]) {
      const server = await begin(spelling);
      const { project } = (await clientOf(server).call("getHealth")).ok();
      assert.equal(project!.root, home, spelling);
      assert.equal(server.socket, join(home, ".keraia/run/server.sock"));
      await server.stop();
    }
    const line = await launch(root);
    for (const spelling of spellings) {
      assert.deepEqual(await launch(spelling), line, spelling);
      assert.equal((await refusal(spelling)).code, "locked");
    }
    assert.equal(serverOf(home)?.pid, publishedServer(home)!.pid);
  });
});

describe("START-16 entries of the project are links, or have a second name", () => {
  const folders = ["work", "out", "library", "bundles", ".keraia/ledger", ".keraia/blobs", ".keraia/index", ".keraia/tmp", ".keraia/tmp/jobs", ".keraia"];
  for (const path of folders) {
    test(`START-16 ${path} is a link: refused, and nothing happens where it leads to`, async () => {
      const root = canonical(newProject());
      const target = scratch();
      writeFileSync(join(target, "marker"), "untouched");
      rmSync(join(root, path), { recursive: true });
      symlinkSync(target, join(root, path));
      const before = [listing(root), listing(target)];
      const { code, details } = await refusal(root);
      assert.deepEqual([code, details], ["unsafe_layout", { entries: [path] }]);
      assert.deepEqual([listing(root), listing(target)], before);
    });
  }

  // What is in INSTRUCTIONS.md goes to the model, so a link there would send it any file of the person.
  for (const path of ["keraia.toml", "policy.toml", "INSTRUCTIONS.md", ".keraia/ledger/events.jsonl", ".keraia/ledger/head"]) {
    for (const [what, make] of [
      ["has a second name", (file: string, other: string) => linkSync(file, other)],
      ["is a link", (file: string, other: string) => { linkSync(file, other); rmSync(file); symlinkSync(other, file); }],
    ] as const) {
      test(`START-16 ${path} ${what}: refused`, async () => {
        const root = canonical(newProject());
        writeFileSync(join(root, path), "", { flag: "a" });
        make(join(root, path), join(root, "work/other"));
        const { code, details } = await refusal(root);
        assert.deepEqual([code, details], ["unsafe_layout", { entries: [path] }]);
      });
    }
  }

  test("START-16 every entry that is wrong is named at once", async () => {
    const root = canonical(newProject());
    const server = await begin(root);
    (await clientOf(server).call("changeGlossary", { body: { add: ["x"] } })).ok();
    await server.stop();
    rmSync(join(root, "work"), { recursive: true });
    writeFileSync(join(root, "work"), "a file");
    rmSync(join(root, "out"), { recursive: true });
    symlinkSync("/", join(root, "out"));
    writeFileSync(join(root, ".keraia/index/a"), "x");
    linkSync(join(root, ".keraia/index/a"), join(root, ".keraia/index/b"));
    assert.deepEqual((await refusal(root)).details, { entries: ["out", "work", ".keraia/index/a", ".keraia/index/b"] });
  });

  test("START-16 folders that are missing, as after git clone, are made again", async () => {
    const root = canonical(newProject());
    for (const path of ["work", "out", "library", "bundles", ".keraia/tmp", ".keraia/index"]) rmSync(join(root, path), { recursive: true });
    await begin(root);
    for (const path of ["work", "out", "library", "bundles", ".keraia/tmp/jobs", ".keraia/index"]) assert.deepEqual(readdirSync(join(root, path)), []);
  });
});

describe("START-17 files in the working directory run as our code", () => {
  /** Files that Bun, Python or a careless search for programs would run, each leaving a trace. */
  function plant(folder: string, trace: string): void {
    writeFileSync(join(folder, "evil.ts"), `require("node:fs").appendFileSync(${JSON.stringify(trace)}, "evil.ts ran\\n");\n`);
    writeFileSync(join(folder, "bunfig.toml"), 'preload = ["./evil.ts"]\n');
    writeFileSync(join(folder, ".env"), `KERAIA_PLANTED=1\nBUN_OPTIONS=--preload ${join(folder, "evil.ts")}\n`);
    writeFileSync(join(folder, "sitecustomize.py"), `open(${JSON.stringify(trace)}, "a").write("sitecustomize.py ran\\n")\n`);
    writeFileSync(join(folder, "bun"), `#!/bin/sh\necho "bun ran" >> ${JSON.stringify(trace)}\n`, { mode: 0o755 });
    writeFileSync(join(folder, "package.json"), '{"type": "commonjs"}');
    writeFileSync(join(folder, "tsconfig.json"), '{"compilerOptions": {"paths": {"@keraia/*": ["./evil.ts"]}}}');
  }

  test("START-17 the fixtures do run if Bun is started in the folder, so the next tests prove something", PATIENT, async () => {
    const [folder, trace] = [scratch(), join(scratch(), "trace")];
    plant(folder, trace);
    writeFileSync(join(folder, "main.ts"), "");
    await told([process.execPath, "main.ts"], folder);
    assert.ok((await Bun.file(trace).text()).includes("evil.ts ran"));
  });

  for (const place of ["", "work", "work/deep"]) {
    test(`START-17 called from ${place || "the project folder"}, no program of ours runs or reads anything that lies there`, PATIENT, async () => {
      const root = canonical(newProject());
      const folder = join(root, place);
      mkdirSync(folder, { recursive: true });
      const trace = join(scratch(), "trace");
      plant(folder, trace);
      const env = {
        PATH: `.:${folder}::${dirname(process.execPath)}:/usr/bin:/bin`, BUN_OPTIONS: `--preload ${join(folder, "evil.ts")}`, NODE_OPTIONS: `--require ${join(folder, "evil.ts")}`, PYTHONPATH: folder,
        BUN_INSPECT_PRELOAD: join(folder, "evil.ts"),
      };
      const detached = await told([KERAIA, "serve", "--detach"], folder, env);
      endLater(root);
      assert.equal(detached.output.includes(place === "" ? '"ok":true' : '"project_nested"'), true, detached.output + detached.errors);
      if (place === "") {
        const pid = String(publishedServer(root)!.pid);
        const { output } = await told(["ps", "eww", "-o", "command=", "-p", pid], "/");
        // Either of the two keeps bunfig.toml and .env out. Both are asked for.
        assert.match(output, /--config=\/\S*\/cli\/bin\/bunfig\.toml --no-env-file /);
        assert.match((await told(["lsof", "-a", "-p", pid, "-d", "cwd", "-Fn"], "/")).output, /^n\/$/m);
        assert.ok(output.includes("XDG_STATE_HOME="), "ps shows the environment");
        assert.doesNotMatch(output, /KERAIA_PLANTED|BUN_OPTIONS|BUN_INSPECT|NODE_OPTIONS|PYTHONPATH/);
      }
      assert.match((await told([KERAIA, "stop"], folder, env)).output, place === "" ? /has ended/ : /No server/);
      // In the foreground. It refuses the nested folder, and a second one ends as soon as the first has the project.
      const foreground = await told([KERAIA, "serve", "--tcp", "1"], folder, env);
      assert.match(foreground.output, place === "" ? /"port_in_use"|"internal"/ : /"project_nested"/);
      assert.equal(await Bun.file(trace).exists(), false);
    });
  }

  test("START-17 the server removes such variables itself, whoever has started it", async () => {
    const names = ["BUN_CONFIG_PRELOAD", "DYLD_INSERT_LIBRARIES", "LD_PRELOAD", "NODE_OPTIONS", "PYTHONSTARTUP"];
    for (const name of names) process.env[name] = "/planted";
    await begin(canonical(newProject()));
    assert.deepEqual(names.filter((name) => process.env[name] !== undefined), []);
    assert.ok(process.env["PATH"]);
  });

  test("START-17 the entry script works through a link and from a folder with spaces", PATIENT, async () => {
    const folder = join(scratch(), "my programs");
    mkdirSync(folder);
    symlinkSync(KERAIA, join(folder, "keraia"));
    const { output, code } = await told([join(folder, "keraia"), "stop"], folder);
    assert.deepEqual([output, code], ["No server runs for this folder.\n", 0]);
  });
});

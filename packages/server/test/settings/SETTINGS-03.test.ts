// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { chmodSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { GEMINI, OPUS, PLAIN, type Room, assertAbsent, halfWritten, room, stage, test } from "./support.ts";

const CANARY = "canary-in-the-file";
const broken = (lines: string) => ({ file }: Room) => writeFileSync(file, `${PLAIN}${lines}`);
const FAULTS: [what: string, breakIt: (room: Room) => void, state: "unreadable" | "invalid", path: string | RegExp][] = [
  ["deleted", ({ file }) => rmSync(file), "unreadable", "keraia.toml"],
  ["without rights", ({ file }) => chmodSync(file, 0), "unreadable", "keraia.toml"],
  ["a folder", ({ file }) => { rmSync(file); mkdirSync(file); }, "unreadable", "keraia.toml"],
  ["a link", ({ file }) => { renameSync(file, `${file}.real`); symlinkSync(`${file}.real`, file); }, "unreadable", "keraia.toml"],
  ["a second name", ({ file }) => linkSync(file, `${file}.other`), "unreadable", "keraia.toml"],
  ["5 MB long", ({ file }) => writeFileSync(file, `${PLAIN}#${"x".repeat(5_000_000)}\n`), "unreadable", "keraia.toml"],
  ["not UTF-8", ({ file }) => writeFileSync(file, Buffer.concat([Buffer.from(PLAIN), Buffer.from([0x23, 0xff, 0xfe, 0x0a])])), "invalid", "keraia.toml"],
  ["a syntax error", broken(`[roles]\nauditor = "${CANARY}\n`), "invalid", "line 5, column 11"],
  ["a key twice", broken(`[roles]\nauditor = "none"\nauditor = "${CANARY}"\n`), "invalid", "line 6, column 1"],
  ["an unknown setting", broken(`[human]\n${CANARY} = 1\n`), "invalid", /^human/],
  ["a value of the wrong kind", broken(`[tools]\nshell = "${CANARY}"\n`), "invalid", "tools.shell"],
  ["a role that names no entry", broken(`[roles]\nauditor = "${CANARY}"\n`), "invalid", "roles.auditor"],
  ["an unknown service", broken(`[models.x]\nprovider = "openai-chat"\nservice = "${CANARY}"\nmodel = "m"\n`), "invalid", "models.x.service"],
  ["another address for a service", broken(`[models.x]\nprovider = "openai-chat"\nservice = "groq"\nmodel = "m"\nbase_url = "https://${CANARY}.example.org/v1"\n`), "invalid", "models.x.base_url"],
  ["no address at all", broken(`[models.x]\nprovider = "openai-chat"\nmodel = "m"\nbase_url = "${CANARY}"\n`), "invalid", "models.x.base_url"],
];

test("SETTINGS-03 a file that cannot be used leaves the settings of before in use, and says what and where", async () => {
  for (const [what, breakIt, state, path] of FAULTS) {
    const one = await room();
    await one.choose({ generator: OPUS });
    const good = one.read();
    const [{ revision, setup }, head] = [await one.settings(), one.events().length];

    breakIt(one);
    const now = await one.settings();
    assert.deepEqual([now.file.state, now.setup, now.revision === undefined], [state, setup, state === "unreadable"], what);
    assert.equal(now.file.fields!.length, 1, what);
    if (typeof path === "string") assert.equal(now.file.fields![0]!.path, path, what);
    else assert.match(now.file.fields![0]!.path, path, what);
    const refused = (await one.preview({ auditor: GEMINI }, now.revision ?? revision!)).refused("settings_invalid");
    assert.deepEqual(refused.details!["fields"], now.file.fields, what);
    (await one.apply({ revision: now.revision ?? revision!, consent: revision! }, { auditor: GEMINI })).refused("settings_invalid");
    // The name of an unknown setting is said, and never a value.
    if (what !== "an unknown setting") assertAbsent([CANARY], now, refused, one.seams.log.entries);
    assert.equal(one.events().length, head, what);

    rmSync(one.file, { recursive: true, force: true });
    writeFileSync(one.file, good);
    assert.equal((await one.settings()).file.state, "in_force", what);
  }
});

test("SETTINGS-03 a file that cannot be written is a refusal, and nothing has changed", async () => {
  for (const code of ["ENOSPC", "EROFS", "EIO"]) {
    const one = await room();
    const [before, head] = [one.read(), one.events().length];
    const shown = await one.shown({ generator: OPUS });
    one.seams.sync.failNext(Object.assign(new Error("injected"), { code, syscall: "fsync" }));
    (await one.apply(shown, { generator: OPUS })).refused("settings_invalid");
    assert.deepEqual([one.read(), one.events().length, halfWritten(one.root)], [before, head, []], code);
    // The ledger is not in doubt because of another file.
    assert.equal((await one.apply(shown, { generator: OPUS })).ok().changed, true);
  }
});

test("SETTINGS-03 sessions begin with the settings in force while the file is broken", async () => {
  const one = await stage({ models: { gen: [] }, toml: `${PLAIN}[models.gen]\nprovider = "faux"\nmodel = "gen-1"\n[roles]\ngenerator = "gen"\n` });
  one.write("[[[");
  const session = await one.create();
  assert.equal(one.events().find((event) => event.type === "session.started")!.session, session);
  assert.equal(readFileSync(one.file, "utf8"), "[[[");
});

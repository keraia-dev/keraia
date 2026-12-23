// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { sha256 } from "@keraia/kernel/core";
import { parseConfig } from "@keraia/kernel/project";
import { namedRoles } from "../../src/ports/index.ts";
import { type Good, readSettings, rewritten } from "../../src/settings/file.ts";
import type { Edit } from "../../src/settings/toml.ts";
import { newProject } from "../support/project.ts";
import { GEMINI, NOBODY, OPUS, PLAIN, room, test, tomlOf } from "./support.ts";

const ENTRY = { service: "google", provider: "gemini", model: 'a "quoted" \\ name' };
const EDITS: Record<string, Edit> = {
  "one role": { roles: { auditor: "none" }, models: {} },
  "all roles": { roles: { generator: "none", extractor: "none", checker: "minicheck", auditor: "none" }, models: {} },
  "an entry and its role": { roles: { auditor: "new" }, models: { new: ENTRY } },
  "two entries and a role that is there": { roles: { generator: "new", checker: "new-2" }, models: { new: ENTRY, "new-2": { ...ENTRY, capabilities: { tools: true } } } },
};

/** Files as people write them. Each is good, and the editor can change it. */
const FILES: Record<string, string> = {
  "nothing but a name": PLAIN,
  "no line end at the end": `${PLAIN}[roles]\ngenerator = "main" # writes\n[models.main]\nprovider = "faux"\nmodel = "m"`,
  "comments everywhere": `# above\n${PLAIN}\n# about the roles\n# two lines\n[roles] # beside\n# before a key\ngenerator   =   'main'   # aligned, single quotes\nauditor     =   "main"   # "none" = [roles]\n# after the last key\n\n# before the models\n[models.main] # main\nprovider = "faux"\nmodel    = "m"\n# the end\n`,
  "Windows": `\ufeff${PLAIN}[roles]\ngenerator = "main"\n\n[models.main]\nprovider = "faux"\nmodel = "m"\n`.replaceAll("\n", "\r\n"),
  "dotted keys": `models.main.provider = "faux"\nmodels.main.model = "m"\nroles.generator = "main"\nproject.name = "test"\nproject.language = "en"\n`,
  "spaced and quoted keys": `${PLAIN}[ "roles" ]\n"generator" = "main"\n[ models . 'main' ]\nprovider = "faux"\nmodel = "m"\n`,
  "models all over the file": `[models.main]\nprovider = "faux"\nmodel = "m"\n\n${PLAIN}\n[models.b]\nprovider = "faux"\nmodel = "b"\n[roles]\ngenerator = "main"\nauditor = "b"\n\n[models.c]\nprovider = "faux"\nmodel = "c"\n[models.c.capabilities]\ntools = true\n\n[human]\ndisplay_name = "x"\n`,
  "a table for all models": `${PLAIN}[models]\nmain = { provider = "faux", model = "m" }\n\n[roles]\ngenerator = "main"\n`,
  "strings with brackets": `[project]\nname = """\n[roles]\ngenerator = "no"\n"""\nlanguage = "en"\n\n[sources]\nlibrary = [ # places\n  "library/", # ]\n  '[models.x]',\n]\n\n[roles]\ngenerator = "main"\n\n[models.main]\nprovider = 'faux'\nmodel = '''m'''\n`,
  "roles in the middle": `[roles]\n\ngenerator = "main"\n\n\n[models.main]\nprovider = "faux"\nmodel = "m"\n\n${PLAIN}`,
};

const goodOf = (text: string): Good => {
  const raw = Bun.TOML.parse(text);
  return { state: "valid", revision: sha256(text), text, config: parseConfig(raw), named: namedRoles(raw) };
};

/** Every line of the file is still there, in the same order and with the same bytes, except for the values of these roles. */
function assertOnly(before: string, after: string, { roles, models }: Edit, what: string): void {
  const lines = before.split("\n");
  const names = Object.keys(roles).join("|");
  const isRole = new RegExp(`^\\s*(?:"?roles"?\\s*\\.\\s*)?"?(${names})"?\\s*=`);
  const without = (line: string) => line.replace(/=(\s*)(""".*?"""|'''.*?'''|"[^"]*"|'[^']*')/, "=$1");
  const added = new RegExp(`^(\\s*|\\[models\\.(${Object.keys(models).join("|") || "-"})\\]|\\[roles\\]|(service|provider|model|capabilities) = .*|(roles\\.)?(${names}) = ".*")\\r?$`);
  let at = 0;
  for (const line of after.split("\n")) {
    if (line === lines[at]) at += 1;
    else if (lines[at] !== undefined && isRole.test(lines[at]!) && without(line) === without(lines[at]!)) at += 1;
    else assert.match(line, added, `${what}: a line that nobody asked for`);
  }
  // The empty rest behind the last line end may have moved.
  assert.ok(at >= lines.length - (lines.at(-1) === "" ? 1 : 0), `${what}: ${JSON.stringify(lines[at])} is gone from ${after}`);
}

test("SETTINGS-04 every comment and every other line stays as it was, and the result means what was wanted", () => {
  for (const [name, file] of Object.entries(FILES)) for (const [how, edit] of Object.entries(EDITS)) {
    const what = `${name}, ${how}`;
    const result = rewritten(goodOf(file), edit);
    assert.ok(result !== undefined, `${what}: it was not changed`);
    assertOnly(file, result, edit, what);
    const [was, now] = [parseConfig(Bun.TOML.parse(file)), parseConfig(Bun.TOML.parse(result))];
    assert.deepEqual(now, { ...was, models: { ...was.models, ...edit.models }, roles: { ...was.roles, ...edit.roles } }, what);
    if (name === "Windows") assert.doesNotMatch(result, /[^\r]\n/, what);
  }
});

test("SETTINGS-04 the same holds for files that nobody would write", () => {
  let seed = 7;
  const random = (below: number) => { seed = createHash("sha256").update(String(seed)).digest().readUInt32LE(0); return seed % below; };
  const pick = <T>(...of: T[]): T => of[random(of.length)]!;
  const noise = () => pick("", "", "\n", "# [roles]\n", "  # auditor = \"x\"\n", "\t\n", "#\n\n");
  const beside = () => pick("", "", " # = \"none\"", "   #[x]");
  const text = (word: string) => pick(`"${word}"`, `'${word}'`, `"""${word}"""`, `'''${word}'''`);
  const eq = () => pick("=", " = ", "   =\t");
  for (let round = 0; round < 1_500; round++) {
    const names = ["main", "b", "c-1"].slice(0, random(4));
    const roles = ["generator", "extractor", "checker", "auditor"].filter(() => random(2) === 0);
    const model = (name: string) => `[${pick("models.", "models . ", '"models".')}${pick(name, `"${name}"`)}]${beside()}\n${noise()}provider${eq()}${text("faux")}${beside()}\n${noise()}model${eq()}${text(`[${name}]`)}\n${pick("", "capabilities = { tools = true, context_window = 9_000 }\n", "price.input = \"1\"\nprice.output = \"2\"\n")}`;
    const parts = [
      `[project]${beside()}\n${noise()}name${eq()}${text("t")}\n`, `[sources]\nlibrary = [${pick("", "\n")}"a", # ]\n'b',]\n`, ...names.map(model),
      ...(random(4) === 0 ? [] : [`[${pick("roles", " roles ", '"roles"')}]${beside()}\n${roles.map((role) => `${noise()}${role}${eq()}${text(pick("none", ...names))}${beside()}\n`).join("")}`]),
    ].map((part) => `${noise()}${part}${noise()}`).sort(() => random(3) - 1);
    const file = parts.join("").replace(/\n$/, () => pick("\n", ""));
    const good = goodOf(file);
    const edit = EDITS[pick(...Object.keys(EDITS))]!;
    const result = rewritten(good, edit);
    assert.ok(result !== undefined, `it was not changed: ${file}`);
    assertOnly(file, result, edit, JSON.stringify(file));
  }
});

test("SETTINGS-04 a file that cannot be changed safely blocks, and the preview has the lines to write", async () => {
  const cases = {
    "all models in one line": `models = { main = { provider = "faux", model = "m" } }\n${PLAIN}`,
    "all roles in one line": `roles = { generator = "none" }\n${PLAIN}`,
  };
  for (const [what, toml] of Object.entries(cases)) {
    const one = await room({ toml });
    const shown = await one.shown({ auditor: GEMINI });
    assert.equal(shown.consent, undefined, what);
    assert.deepEqual(shown.setup.problems.filter(({ blocks }) => blocks).map(({ code }) => code), ["file_not_editable"], what);
    (await one.apply({ revision: shown.revision, consent: shown.revision }, { auditor: GEMINI })).refused("consent_changed");
    assert.equal(one.read(), toml, what);

    // Written by hand, they are the choice.
    const root = newProject();
    writeFileSync(tomlOf(root), `${shown.changes.map(({ name, value }) => `${name} = ${value}\n`).join("")}${PLAIN}`);
    const byHand = readSettings(root);
    assert.ok(byHand.state === "valid", JSON.stringify(byHand));
    assert.deepEqual([byHand.config.roles.auditor, byHand.config.models["google"]!.model], ["google", GEMINI.model]);
  }
});

test("SETTINGS-04 every kind of choice, applied to the file that init writes", async () => {
  const one = await room();
  const before = one.read();
  await one.choose({ generator: OPUS, extractor: { use: "entry", entry: "nobody" } as never }).then(() => assert.fail("there is no such entry"), () => {});
  await one.choose({ generator: OPUS });
  await one.choose({ extractor: { use: "entry", entry: "anthropic" }, checker: { use: "minicheck" }, auditor: GEMINI });
  await one.choose({ checker: NOBODY });
  const after = one.read().split("\n");
  for (const line of before.split("\n").filter((line) => line.includes("#"))) assert.ok(after.includes(line), line);
  assert.deepEqual((await one.settings()).file, { state: "in_force", edited: [], needsRestart: [] });
});

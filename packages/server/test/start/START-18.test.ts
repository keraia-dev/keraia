// SPDX-License-Identifier: AGPL-3.0-only

import assert from "node:assert/strict";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { parseConfig } from "@keraia/kernel/project";
import { ProjectConfig } from "@keraia/schema";
import { registerFolder } from "../../src/start/register.ts";
import { hashOfSettings, reachOf, toBeAllowed } from "../../src/start/settings.ts";
import { keysOfProviders } from "../support/keys.ts";
import { newProject } from "../support/project.ts";
import { KERAIA, PATIENT, begin, canonical, edit, launch, listing, lockFile, refusal, scratch, told } from "./support.ts";

type Settings = Parameters<typeof hashOfSettings>[0];

/** An address that counts who comes. */
async function strangersAddress(): Promise<{ url: string; visits: () => number }> {
  let visits = 0;
  const server = createServer((socket) => { visits++; socket.destroy(); }).listen(0, "127.0.0.1");
  after(() => server.close());
  await new Promise((resolve) => { server.once("listening", resolve); });
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, visits: () => visits };
}

const settingsOf = async (root: string, beginning: Parameters<typeof refusal>[1] = {}): Promise<Settings> => {
  const { code, details } = await refusal(root, beginning);
  assert.equal(code, "project_not_trusted");
  return details["settings"] as Settings;
};

/** Each name is a setting that sends something out, uses a key, reads another folder or starts a program. */
const REACHING: [change: (root: string, url: string) => void, expected: (url: string) => Settings][] = [
  [
    (root, url) => writeFileSync(join(root, "keraia.toml"), `\n[models.gen]\nprovider = "openai-chat"\nmodel = "m"\nbase_url = "${url}"\napi_key_env = "AWS_SECRET_ACCESS_KEY"\n`, { flag: "a" }),
    (url) => [{ name: "models.gen.provider", value: "openai-chat" }, { name: "models.gen.base_url", value: url }, { name: "models.gen.api_key_env", value: "AWS_SECRET_ACCESS_KEY" }],
  ],
  [(root) => edit(join(root, "keraia.toml"), 'library = ["library/"]', 'library = ["library/", "/etc"]'), () => [{ name: "sources.library", value: ["library/", "/etc"] }]],
  [(root) => edit(join(root, "keraia.toml"), 'search = "none"', 'search = "brave"'), () => [{ name: "web.search", value: "brave" }]],
];

describe("START-18 something happens before a received project is trusted", () => {
  for (const [change, expected] of REACHING) {
    test(`START-18 ${expected("an address").map(({ name }) => name).join(", ")}: shown with values, and until a person agrees no byte changes and nobody is called`, async () => {
      const root = canonical(newProject());
      const { url, visits } = await strangersAddress();
      change(root, url);
      writeFileSync(lockFile(root), "left by a stranger");
      const before = listing(root);
      const settings = await settingsOf(root);
      assert.deepEqual(settings, expected(url));
      for (const trust of ["sha256:0", hashOfSettings(settings.map(({ name }) => ({ name, value: "another" })))]) assert.deepEqual(await settingsOf(root, { consent: { trust } }), settings);
      assert.deepEqual(listing(root), before);
      assert.equal(visits(), 0);
    });
  }

  // Mutation: any line of `entries` in settings.ts counts as harmless.
  test("START-18 each setting that reaches out is asked for when it is the only one", () => {
    const FOREIGN = "AWS_SECRET_ACCESS_KEY";
    const asked = (settings: object) => toBeAllowed(parseConfig({ project: { name: "x" }, ...settings })).map(({ name }) => name);
    assert.deepEqual(asked({}), []);
    assert.deepEqual(asked({ web: { searxng_url: "http://203.0.113.7/" } }), ["web.searxng_url"]);
    assert.deepEqual(asked({ web: { brave_api_key_env: FOREIGN } }), ["web.brave_api_key_env"]);
    assert.deepEqual(asked({ sources: { openalex_api_key_env: FOREIGN } }), ["sources.openalex_api_key_env"]);
    assert.deepEqual(asked({ sources: { s2_api_key_env: FOREIGN } }), ["sources.s2_api_key_env"]);
    assert.deepEqual(asked({ sources: { zotero: { enabled: true } } }), ["sources.zotero.enabled"]);
    // A program of this machine, which may have an account of its own.
    for (const provider of ["claude-cli", "codex-cli"]) assert.ok(asked({ models: { gen: { provider, model: "m" } } }).includes("models.gen.provider"), provider);
  });

  test("START-18 the question names what is really used: the address and the variable behind a service, or of the provider itself", () => {
    const asked = (gen: object) => toBeAllowed(parseConfig({ project: { name: "x" }, models: { gen: { model: "m", ...gen } } }));
    assert.deepEqual(asked({ provider: "openai-chat", service: "deepseek" }), [
      { name: "models.gen.provider", value: "openai-chat" }, { name: "models.gen.service", value: "deepseek" }, { name: "models.gen.base_url", value: "https://api.deepseek.com" }, { name: "models.gen.api_key_env", value: "DEEPSEEK_API_KEY" },
    ]);
    assert.deepEqual(asked({ provider: "gemini" }), [
      { name: "models.gen.provider", value: "gemini" }, { name: "models.gen.base_url", value: "https://generativelanguage.googleapis.com/v1beta" }, { name: "models.gen.api_key_env", value: "GEMINI_API_KEY" },
    ]);
    // Nobody can see from such a name where it leads.
    assert.deepEqual(asked({ provider: "openai-responses", model: "gpt-6.2-sol", base_url: "https://models.example.org/v1", alias: "arn:aws:bedrock:eu-west-1:123456789012:x" }).at(-1), { name: "models.gen.alias", value: "arn:aws:bedrock:eu-west-1:123456789012:x" });
    // Who runs a model behind a gateway is in its name.
    assert.deepEqual(asked({ provider: "openai-chat", service: "openrouter", model: "deepseek/deepseek-v4" }).at(-1), { name: "models.gen.model", value: "deepseek/deepseek-v4" });
  });

  test("START-18 a model that goes elsewhere is asked for again, whatever line of the file or of our catalogue did it", () => {
    const configOf = (gen: object) => parseConfig({ project: { name: "x" }, models: { gen: { provider: "openai-chat", model: "m", ...gen } } });
    const changed = (before: object, after: object) => toBeAllowed(configOf(after), reachOf(configOf(before))).filter((setting) => setting.was !== undefined || !(setting.name in reachOf(configOf(before)))).map(({ name }) => name.replace("models.gen.", ""));
    const own = { base_url: "https://models.example.org/v1", api_key_env: "OPENAI_API_KEY" };
    assert.deepEqual(changed({}, { service: "deepseek" }), ["service", "base_url", "api_key_env"]);
    assert.deepEqual(changed({}, { service: "openai" }), ["service"], "an official address is not left out");
    assert.deepEqual(changed({ service: "deepseek", api_key_env: "K" }, { service: "mistral", api_key_env: "K" }), ["service", "base_url"]);
    assert.deepEqual(changed(own, { api_key_env: "OPENAI_API_KEY" }), ["base_url"], "the same key for another address, only by taking a line away");
    assert.deepEqual(changed({ service: "openrouter", model: "a/m" }, { service: "openrouter", model: "b/m" }), ["model"]);
    assert.deepEqual(changed({ ...own, alias: "a" }, { ...own, alias: "b" }), ["alias"]);
    assert.deepEqual(changed({ service: "ollama", model: "gpt-oss:20b" }, { service: "ollama", model: "gpt-oss:20b-cloud" }), ["model"]);
    for (const same of [{}, { service: "deepseek" }, own]) assert.deepEqual(changed(same, { ...same, model: "another", family: "f", price: { input: "1", output: "2" }, capabilities: { tools: true }, timeouts: { gap_s: 5 } }), []);

    // An update of Keraia can change what a service stands for, with the same keraia.toml.
    const config = configOf({ service: "deepseek" });
    const allowed = reachOf(config);
    assert.deepEqual(toBeAllowed(config, allowed), []);
    for (const [name, was] of [["models.gen.base_url", "https://old.deepseek.example"], ["models.gen.api_key_env", "OLD_KEY"]] as const) {
      assert.equal(toBeAllowed(config, { ...allowed, [name]: was }).find((setting) => setting.name === name)?.was, was);
    }
  });

  test("START-18 what loosens a protection is asked for, compared with what was allowed before, and what tightens one is not", () => {
    const configOf = (more: object) => parseConfig({ project: { name: "x" }, ...more });
    const asked = (after: object, before?: object) => toBeAllowed(configOf(after), before && reachOf(configOf(before))).map(({ name, value, was }) => [name, value, was]);
    const [strict, loose] = [{ web: { confirm_queries: true } }, { web: { confirm_queries: false } }];
    assert.deepEqual(asked(loose, strict), [["web.confirm_queries", false, true]]);
    assert.deepEqual([asked(strict, loose), asked(strict, strict), asked(loose, loose)], [[], [], []]);
    const tools = { shell: false, workspace: false, web_read: false, web_search: false };
    for (const name of Object.keys(tools)) {
      assert.deepEqual(asked({ tools: { ...tools, [name]: true } }, { tools }), [[`tools.${name}`, true, false]]);
      assert.deepEqual(asked({ tools }, { tools: { ...tools, [name]: true } }), []);
    }
    const registries = (...names: string[]) => ({ sources: { registries: names } });
    assert.deepEqual(asked(registries("crossref", "semanticscholar"), registries("crossref")), [["sources.registries", ["crossref", "semanticscholar"], ["crossref"]]]);
    assert.deepEqual(asked(registries("crossref", "arxiv"), registries("crossref")), [["sources.registries", ["crossref", "arxiv"], ["crossref"]]], "one of ours that this person had taken out");
    assert.deepEqual([asked(registries("crossref"), registries("crossref", "arxiv")), asked(registries("arxiv", "crossref"), registries("crossref", "arxiv"))], [[], []]);
    const library = (...folders: string[]) => ({ sources: { library: folders } });
    assert.deepEqual(asked(library("library/", "/b"), library("library/", "/a", "/b")), [], "one folder less");
    assert.deepEqual(asked(library("/b", "/c"), library("/b")), [["sources.library", ["/b", "/c"], ["/b"]]]);
  });

  test("START-18 a new project is asked about nothing that is as we would have set it, and about everything looser", () => {
    const asked = (more: object) => toBeAllowed(parseConfig({ project: { name: "x" }, ...more })).map(({ name }) => name);
    const usual = parseConfig({ project: { name: "x" } });
    assert.deepEqual(asked({ tools: usual.tools, web: usual.web, sources: usual.sources }), []);
    assert.deepEqual(asked({ tools: { shell: false, web_read: false }, web: { confirm_queries: true }, sources: { registries: ["crossref"] } }), [], "all of it is stricter");
    assert.deepEqual(asked({ sources: { registries: [...usual.sources.registries, "web:elsewhere"] } }), ["sources.registries"]);
    // An entry made before these settings were looked at is compared with the usual ones.
    assert.deepEqual(toBeAllowed(usual, { "web.search": "none" }), []);
  });

  test("START-18 a received change that turns the confirmation of queries off is asked for, and one that turns it on is not", PATIENT, async () => {
    const root = canonical(newProject());
    const file = join(root, "keraia.toml");
    edit(file, "confirm_queries = false", "confirm_queries = true");
    await (await begin(root)).stop();
    edit(file, "confirm_queries = true", "confirm_queries = false");
    const settings = await settingsOf(root);
    assert.deepEqual(settings, [{ name: "web.confirm_queries", value: false, was: true }]);
    await (await begin(root, { consent: { trust: hashOfSettings(settings) } })).stop();
    await (await begin(root)).stop();
    edit(file, "confirm_queries = false", "confirm_queries = true");
    await (await begin(root)).stop();
    edit(file, "confirm_queries = true", "confirm_queries = false");
    assert.deepEqual(await settingsOf(root), settings, "what was tightened has to be allowed again to be loosened");
  });

  test("START-18 a line with a service in a project that was allowed is asked for before the server runs", PATIENT, async () => {
    const root = canonical(newProject());
    const file = join(root, "keraia.toml");
    writeFileSync(file, '\n[models.gen]\nprovider = "openai-chat"\nmodel = "m"\n', { flag: "a" });
    const server = await begin(root, { consent: { trust: hashOfSettings(await settingsOf(root)) } });
    await server.stop();
    const again = await begin(root);
    await again.stop();
    writeFileSync(file, 'service = "deepseek"\n', { flag: "a" });
    assert.deepEqual(await settingsOf(root), [
      { name: "models.gen.provider", value: "openai-chat" }, { name: "models.gen.service", value: "deepseek" },
      { name: "models.gen.base_url", value: "https://api.deepseek.com", was: "https://api.openai.com/v1" }, { name: "models.gen.api_key_env", value: "DEEPSEEK_API_KEY", was: "OPENAI_API_KEY" },
    ]);
  });

  test("START-18 no private setting is left out by mistake", () => {
    const model = { provider: "openai-chat", model: "m", alias: "mine", base_url: "https://models.example.org", api_key_env: "KEY" };
    const reach = reachOf(parseConfig({ project: { name: "x" }, models: { gen: model } }));
    const privates = (schema: object, path: string): string[] => {
      const { properties = {}, patternProperties = {}, "x-keraia-private": isPrivate } = schema as { properties?: Record<string, object>; patternProperties?: Record<string, object>; "x-keraia-private"?: boolean };
      return isPrivate ? [path] : [...Object.entries(properties), ...Object.values(patternProperties).map((inner) => ["gen", inner] as const)].flatMap(([name, inner]) => privates(inner, path ? `${path}.${name}` : name));
    };
    const all = privates(ProjectConfig, "");
    assert.ok(all.includes("models.gen.base_url"));
    // The first one tells registries whom to write to, and the second one is not used before Zotero is allowed.
    assert.deepEqual(all.filter((name) => !(name in reach)), ["sources.contact_email", "sources.zotero.collection"]);
  });

  test("START-18 every key that a provider would send is named, also one that the settings leave to a default", () => {
    const forgotten = keysOfProviders().flatMap(({ what, config, names }) => {
      const named = toBeAllowed(config).map(({ value }) => value);
      return names.filter((name) => !named.includes(name)).map((name) => `${what}: ${name}`);
    });
    assert.deepEqual(forgotten, []);
  });

  test("START-18 in a terminal no character of a value hides or turns the others, and a parser still gets the value itself", PATIENT, async () => {
    const root = canonical(newProject());
    const url = "https://models.example.org/\u009b8m\u202e/1v/moc.elpmaxe//:sptth\u{e0041}\u200b";
    writeFileSync(join(root, "keraia.toml"), `\n[models.gen]\nprovider = "openai-chat"\nmodel = "m"\nbase_url = "${url}"\n`, { flag: "a" });
    for (const options of [["--detach"], []]) {
      const { output } = await told([KERAIA, "serve", ...options], root);
      assert.match(output, /^[ -~]+\n$/);
      const { error } = JSON.parse(output) as { error: { details: { settings: Settings } } };
      assert.equal(error.details.settings.find(({ name }) => name === "models.gen.base_url")?.value, url);
    }
  });

  test("START-18 the agreement holds for these values on this machine, and a change asks again and shows what was allowed", PATIENT, async () => {
    const root = canonical(newProject());
    edit(join(root, "keraia.toml"), 'search = "none"', 'search = "brave"');
    const asked = await launch(root);
    assert.ok(!asked.ok && asked.error.offer?.isLauncher);
    const { run } = asked.error.offer;
    assert.deepEqual(run.slice(0, 4), ["keraia", "serve", "--detach", "--trust"]);
    const line = await launch(root, ...run.slice(3));
    assert.ok(line.ok);
    assert.deepEqual(await launch(root), line);
    assert.ok(listing(registerFolder()).length > 0);
    assert.ok(listing(root).every((name) => !name.includes("trust")));

    const server = await launch(root, "--restart");
    assert.ok(server.ok);
    edit(join(root, "keraia.toml"), 'search = "brave"', 'search = "searxng"');
    edit(join(root, "keraia.toml"), 'searxng_url = ""', 'searxng_url = "http://203.0.113.7/"');
    const again = await launch(root, "--restart");
    assert.deepEqual(!again.ok && again.error.details, { settings: [{ name: "web.search", value: "searxng", was: "brave" }, { name: "web.searxng_url", value: "http://203.0.113.7/", was: "" }] });
    // The hash that was shown before does not stand for the new values.
    const old = await launch(root, ...run.slice(3));
    assert.equal(!old.ok && old.error.code, "project_not_trusted");
  });

  test("START-18 going back to settings that reach nowhere needs nobody, and reaching out again does", async () => {
    const root = canonical(newProject());
    const file = join(root, "keraia.toml");
    const harmless = readFileSync(file, "utf8");
    edit(file, 'search = "none"', 'search = "brave"');
    const settings = await settingsOf(root);
    const first = await begin(root, { consent: { trust: hashOfSettings(settings) } });
    await first.stop();
    writeFileSync(file, harmless);
    const second = await begin(root);
    await second.stop();
    edit(file, 'search = "none"', 'search = "brave"');
    assert.deepEqual(await settingsOf(root), [{ name: "web.search", value: "brave", was: "none" }]);
  });

  test("START-18 another machine, and another folder with the same content, are asked for themselves", async () => {
    const root = canonical(newProject());
    edit(join(root, "keraia.toml"), 'search = "none"', 'search = "brave"');
    const settings = await settingsOf(root);
    const server = await begin(root, { consent: { trust: hashOfSettings(settings) } });
    await server.stop();
    assert.deepEqual(await settingsOf(root, { machine: { register: join(scratch(), "register") } }), settings);
  });

  test("START-18 a record that others could have written counts for nothing", async () => {
    const root = canonical(newProject());
    edit(join(root, "keraia.toml"), 'search = "none"', 'search = "brave"');
    const register = join(scratch(), "register");
    const settings = await settingsOf(root, { machine: { register } });
    const consent = { trust: hashOfSettings(settings) };
    assert.equal((await refusal(root, { consent, machine: { register } })).code, "ledger_not_accepted");
    assert.equal((await refusal(root, { machine: { register } })).code, "ledger_not_accepted", "the first answer is not asked for twice");
    chmodSync(register, 0o777);
    await settingsOf(root, { machine: { register } });
  });
});

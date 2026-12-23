// SPDX-License-Identifier: AGPL-3.0-only

// What an answer and the log say when something breaks. HTTP-10 needs processes: how Bun treats an exception depends on
// NODE_ENV, and what it prints by itself goes past our log.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { parseConfig } from "@keraia/kernel/project";
import type { ProjectConfig } from "@keraia/schema";
import type { Parts } from "../../src/app.ts";
import type { StartError } from "../../src/codes.ts";
import { redactorOf } from "../../src/http/redact.ts";
import { LIMITS } from "../../src/limits.ts";
import { cursorOf } from "../../src/ports/index.ts";
import { type StartDeps, createStart } from "../../src/start/index.ts";
import { TestClient } from "../support/client.ts";
import { keysOfProviders } from "../support/keys.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { startTestServer } from "../support/server.ts";
import { within } from "../support/wait.ts";
import { CANARY, STAGES } from "./broken.ts";
import { fakes } from "./support.ts";

describe("HTTP-10 an exception with a key in its text shows none of it, at whatever stage", () => {
  for (const mode of [undefined, "development", "production"]) {
    test(`with NODE_ENV ${mode ?? "not set"}`, async () => {
      const root = newProject();
      const { NODE_ENV: _, ...env } = process.env;
      const written = () => globSync("**/server.log*", { cwd: join(root, ".keraia") }).map((path) => readFileSync(join(root, ".keraia", path), "utf8")).join("\n");
      const child = spawn(process.execPath, [join(import.meta.dirname, "broken.ts"), root], { env: { ...env, ...(mode && { NODE_ENV: mode }) }, stdio: ["ignore", "pipe", "pipe"] });
      after(() => { child.kill("SIGKILL"); });
      let [output, printed] = ["", ""];
      child.stderr.setEncoding("utf8").on("data", (text: string) => { printed += text; });
      await within(new Promise<void>((resolve, reject) => {
        child.stdout.setEncoding("utf8").on("data", (text: string) => { output += text; if (output.includes("\n")) resolve(); });
        child.once("close", () => reject(new Error(`the server ended: ${printed}`)));
      }), () => `the server did not start: ${printed}`);
      const client = new TestClient(join(root, ".keraia/run/server.sock"), cursorOf(ledgerOf(root)[0]!));
      const answers: string[] = [];
      for (const { stage, method, path, status } of STAGES) {
        const headers = method === "GET" ? {} : { "Content-Type": "application/json", "Idempotency-Key": `broken-${stage.padEnd(16, "0")}`, "X-Keraia-Seen": cursorOf(ledgerOf(root)[0]!) };
        const answer = await client.send(method, path, headers, method === "GET" ? undefined : '{"add":["A1"]}');
        const body = await answer.text();
        assert.equal(answer.status, status, stage);
        if (stage === "failing-twice") assert.equal(body, "", stage);
        else if (status === 500) {
          const { error } = JSON.parse(body) as { error: Record<string, unknown> };
          assert.equal(error["code"], "internal", stage);
          assert.deepEqual(Object.keys(error).sort(), ["applied", "code", "message", "requestId"], stage);
          assert.ok(written().includes(`"request":"${error["requestId"]}"`), `${stage}: the log has no entry for the request`);
        } else assert.equal(body, "event: hello\n", stage);
        answers.push(JSON.stringify([...answer.headers]), body);
      }
      assert.match(written(), /"code":"stream_failed"/);
      child.kill("SIGKILL");
      for (const [what, text] of [["an answer", answers.join("\n")], ["the log", written()], ["the standard error", printed], ["the standard output", output]] as const) {
        assert.equal(text.includes(CANARY), false, `${what} shows the text of an exception: ${text}`);
        assert.doesNotMatch(text, /<html|import \{|=> \{/, `${what} shows source code`);
      }
    });
  }
});

test("HTTP-10 a client that leaves its stream is no fault, and the log says nothing about it", async () => {
  const { client, seams } = await startTestServer({ limits: { published: { ...LIMITS.published, streams: 1 } } });
  const open = async (): Promise<AbortController> => {
    for (;;) {
      const abort = new AbortController();
      const { status } = await client.send("GET", "/v1/events?after=start", {}, undefined, abort.signal);
      if (status === 200) return abort;
      assert.equal(status, 429);
    }
  };
  // The only place is free again when the server has noticed that its client has gone.
  for (let count = 0; count < 4; count++) (await open()).abort();
  assert.deepEqual(seams.log.entries, []);
});

/** One value for each private setting, and one for each key they name. */
const ENV = { CANARY_MODEL_KEY: "sk-canary-model-77aa", CANARY_OPENALEX_KEY: "canary-openalex-77bb", CANARY_S2_KEY: "canary-s2-77cc", CANARY_BRAVE_KEY: "canary-brave-77dd" };
const DEFAULTS = parseConfig({ project: { name: "x" } });
const withSecrets = (config: ProjectConfig): ProjectConfig => ({
  ...config,
  models: { main: { provider: "openai-chat", model: "m", family: "f", base_url: "https://canary-user:canary-p%40ss@models.example.org/canary/v1", api_key_env: "CANARY_MODEL_KEY" } },
  sources: {
    ...config.sources, contact_email: "canary-contact@example.org", openalex_api_key_env: "CANARY_OPENALEX_KEY", s2_api_key_env: "CANARY_S2_KEY", library: ["library/", "/canary/papers"],
    zotero: { enabled: false, collection: "canary-collection" },
  },
  web: { ...config.web, search: "searxng", searxng_url: "https://searx.example.org/canary-search", brave_api_key_env: "CANARY_BRAVE_KEY" },
});
/** Everything of it that must not get out, and none of it is a part of another one. */
const SECRETS = [
  "canary-user", "canary-p@ss", "canary-p%40ss", "models.example.org", "/canary/v1", "searx.example.org", "/canary-search", "canary-contact@example.org", "/canary/papers", "canary-collection",
  ...Object.keys(ENV), ...Object.values(ENV),
];
const inBase64 = (value: string) => ["", "x", "xx"].map((before) => Buffer.from(`${before}${value}`).toString("base64").replace(/=+$/, "").slice(before.length + 1, -1));
const leaks = (text: string) => SECRETS.filter((value) => [value, encodeURIComponent(value), ...inBase64(value)].some((form) => text.toLowerCase().includes(form.toLowerCase())));

describe("HTTP-11 a private setting or a key gets neither into the ledger nor into the log nor to a client", () => {
  const start = (deps: StartDeps) => {
    const real = createStart(deps);
    return { ...real, inspect: (folder: string) => { const site = real.inspect(folder); return { ...site, config: withSecrets(site.config) }; } };
  };
  before(() => { Object.assign(process.env, ENV); });
  after(() => { for (const name of Object.keys(ENV)) delete process.env[name]; });

  test("a server whose settings are full of them shows none, not even where a module writes the text of an error into the log", async () => {
    // A module that does what no module may do: it writes the text of an error into the log.
    const text = `401 for Bearer ${ENV.CANARY_MODEL_KEY} at https://canary-user:canary-p%40ss@models.example.org/canary/v1/chat, ask canary-contact@example.org; Basic ${Buffer.from("canary-user:canary-p@ss").toString("base64")}`;
    assert.ok(leaks(text).length >= 6, "the text has nothing to hide");
    const createHttp: Parts["createHttp"] = (deps) => fakes({ exportBundle: { command: { decide() { deps.log.write("error", "call_failed", { error: text }); throw new Error(text); }, answer: () => assert.fail() } } }).createHttp!(deps);
    const { client, root, seams } = await startTestServer({ parts: { createStart: start, createHttp } });
    const answers: unknown[] = [(await client.call("getHealth")).ok(), (await client.call("getCapabilities")).ok(), (await client.call("changeGlossary", { body: { add: ["A1"] } })).ok()];
    answers.push((await client.call("exportBundle", { body: { document: "a-review" } })).refused("internal"));
    const stream = await client.stream();
    await stream.until("caught_up");
    answers.push(stream.frames);
    assert.deepEqual(leaks(JSON.stringify(answers)), []);

    const entry = seams.log.entries.find(({ code }) => code === "call_failed");
    assert.match(String(entry?.facts["error"]), /^401 for Bearer \[redacted\] at \[redacted\]\/chat, ask \[redacted\]; Basic /);
    assert.deepEqual(leaks(JSON.stringify(seams.log.entries)), []);

    const config = ledgerOf(root).findLast(({ type }) => type === "config.recorded");
    assert.match(JSON.stringify(config), /"library":\["library\/","external"\]/, "these settings were in force");
    for (const path of globSync("**/*", { cwd: join(root, ".keraia"), withFileTypes: true }).filter((file) => file.isFile()).map((file) => join(file.parentPath, file.name))) assert.deepEqual(leaks(readFileSync(path, "latin1")), [], path);
  });

  test("the redactor finds each value as it is, percent-encoded and in base64, and changes nothing else", () => {
    const redact = redactorOf(withSecrets(DEFAULTS), ENV);
    for (const value of SECRETS) {
      for (const form of [value, encodeURIComponent(value), value.toUpperCase()]) assert.equal(redact(`before ${form} behind`), "before [redacted] behind", form);
      for (const before of ["", "a", "ab", "abc"]) {
        const hidden = redact(`<${Buffer.from(`${before}${value} and more`).toString("base64")}> <${Buffer.from(`${before}${value} and more`).toString("base64url")}>`);
        assert.deepEqual(leaks(hidden), [], `${value} behind ${before.length}`);
      }
    }
    const harmless = "GET /v1/models answered 401; the canary sings, user 7 at http://localhost:1234 \u202e\n[ok]";
    assert.equal(redact(harmless), harmless);
  });

  test("the redactor knows every key that a provider reads, also one that the settings leave to a default", () => {
    const shown = keysOfProviders().flatMap(({ what, config, names }) => names.filter((name) => {
      const key = `canary-key-of-${name}`;
      return redactorOf(config, { [name]: key })(`refused ${key}.`) !== "refused [redacted].";
    }).map((name) => `${what}: ${name}`));
    assert.deepEqual(shown, []);
  });

  test("the key of a service is hidden although the settings do not name its variable, and so is one that is only set", () => {
    const config = parseConfig({ project: { name: "x" }, models: { gen: { provider: "openai-chat", service: "deepseek", model: "m" } } });
    const env = { DEEPSEEK_API_KEY: "canary-of-the-service", MISTRAL_API_KEY: "canary-of-another", S2_API_KEY: "canary-of-a-registry", BRAVE_API_KEY: "canary-of-the-search" };
    assert.equal(redactorOf(config, env)(`401 for Bearer ${Object.values(env).join(", ")}`), "401 for Bearer [redacted], [redacted], [redacted], [redacted]");
  });

  test("the name a customer gave to a model is hidden: it may hold the number of an account", () => {
    const alias = "arn:aws:bedrock:eu-west-1:123456789012:application-inference-profile/abc";
    const config = parseConfig({ project: { name: "x" }, models: { gen: { provider: "openai-chat", model: "m", base_url: "https://models.example.org/v1", alias } } });
    assert.equal(redactorOf(config, {})(`404 for ${alias}, ${encodeURIComponent(alias)}`), "404 for [redacted], [redacted]");
  });

  test("settings that are none hide nothing", () => {
    const redact = redactorOf(DEFAULTS, {});
    const text = "an error of http://127.0.0.1:8080/v1 with no secret in it";
    assert.equal(redact(text), text);
    // Too short to be a secret, and it would tear every text to pieces.
    const short = redactorOf(withSecrets(DEFAULTS), { CANARY_MODEL_KEY: "", CANARY_S2_KEY: "a" });
    assert.equal(short(text), text);
  });

  test("a mistake in keraia.toml is reported with the number of its line, and without the line itself", async () => {
    const root = newProject();
    const path = join(root, "keraia.toml");
    const settings = readFileSync(path, "utf8");
    const [first, last] = [settings.split("\n").length + 1, "\n[tools.later]\nx = [\n1,\n]\n"];
    for (const [line, broken] of [
      [first, `contact_email = "canary-contact@example.org`], [first + 2, `[models.main]\nprovider = "openai-chat"\nbase_url = 'https://canary-user:canary-p@ss@models.example.org' x`],
      [first, `[web]\nsearxng_url = "https://searx.example.org/canary-search"`], [first + 1, `[models.main]\nbase_url = """\nhttps://canary-user:canary-p@ss@models.example.org\n`],
    ] as const) {
      writeFileSync(path, `${settings}\n${broken}\n${last}`);
      await assert.rejects(startTestServer({ root }), (error: StartError) => {
        assert.equal(error.code, "settings_invalid");
        assert.deepEqual(error.details, { file: "keraia.toml", fields: [{ path: "keraia.toml", problem: `keraia.toml: the statement that begins on line ${line} is not TOML` }] });
        assert.deepEqual(leaks(`${error.message} ${JSON.stringify(error.details)}`), []);
        return true;
      });
    }
  });
});

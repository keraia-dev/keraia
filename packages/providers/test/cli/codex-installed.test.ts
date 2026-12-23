// SPDX-License-Identifier: AGPL-3.0-only

// The installed Codex, with an invented sign-in and against a vendor on this machine. Nothing leaves the machine, no
// keychain is within its reach, and the home of whoever runs this is neither read nor written. What it does here is what
// the stand-in of codex.test.ts imitates.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { isTooLong } from "../../../host/src/loop/epoch.ts";
import { describe as about, rehearseCodex } from "../../src/cli/codex-app.ts";
import { findProgram } from "../../src/cli/process.ts";
import { askClient, notePaid } from "../../src/cli/status.ts";
import { type Collected, type Message, type ModelConfig, type ModelRequest, collect, createProvider, paidWith, respond } from "../../src/index.ts";
import { type ClientUnderTest, TOOLS, clientLaws } from "../support/client-laws.ts";
import {
  CODEX_ADDRESS, CODEX_FAILURES, CODEX_MODEL, type CodexPlace, type CodexPlaceOptions, codexCall, codexEvents, codexPlace, codexStream, codexText, codexToken, installedCodex, until,
} from "../support/clients.ts";
import { type Answer, json } from "../support/server.ts";
import { hasOpenssl } from "../support/vendor.ts";

const installed = installedCodex();
const skip = process.platform !== "darwin" ? "clients can be confined only on macOS" : !installed ? "codex is not installed here" : !hasOpenssl() ? "openssl is not installed here" : false;
const slow = { timeout: 180_000, skip };
const config: ModelConfig = { provider: "codex-cli", model: CODEX_MODEL };
const codex: ClientUnderTest = { id: "codex-cli", model: CODEX_MODEL, address: CODEX_ADDRESS, skip, place: (answer, login) => codexPlace({ path: installed!.path, answer, ...(login && { login }) }) };
clientLaws("the installed codex", codex);

const question: ModelRequest = { system: "You write.", messages: [{ role: "user", text: "Say it." }] };
const conversation: ModelRequest = { ...question, tools: TOOLS, cacheKey: "one" };
type Ask = (request?: ModelRequest, signal?: AbortSignal) => Promise<Collected>;
async function withCodex(options: Omit<CodexPlaceOptions, "path"> | CodexPlaceOptions["answer"], work: (place: CodexPlace, ask: Ask) => Promise<void>): Promise<void> {
  notePaid("codex-cli", "plan");
  await using place = await codexPlace({ path: installed!.path, ...(typeof options === "function" ? { answer: options } : options) });
  const provider = createProvider(config, { env: place.env, confinement: place.confinement });
  await work(place, (request = question, signal) => collect(respond(provider, request, { retry: { maxRetries: 0 }, ...(signal && { signal }) })));
}
const failure = (result: Collected) => { assert.ok(!result.ok, JSON.stringify(result)); return result.error; };
const good = (result: Collected) => { assert.ok(result.ok, JSON.stringify(result)); return result; };
const goOn = (messages: readonly Message[], text: string, ...next: Message[]): Message[] => [...messages, { role: "assistant", text }, ...next];

describe("the installed codex", () => {
  test("AGENT-26 AGENT-25 it passes its rehearsal with every model it lists and every effort, in a home full of settings, hooks, servers and memories", slow, async () => {
    const never = new AbortController().signal;
    const client = { program: findProgram("codex", { PATH: installed!.path }), env: { PATH: installed!.path }, confinement: { keychain: false as const } };
    const { models } = await about(client, never);
    assert.ok(models.some(({ slug }) => slug === CODEX_MODEL));
    for (const { slug } of models) await rehearseCodex(client, String(slug), undefined, never);
    for (const effort of ["low", "medium", "high", "xhigh", "max"] as const) await rehearseCodex(client, CODEX_MODEL, effort, never);
  });

  test("AGENT-24 with settings of an organisation it gets no prompt, and neither do their hooks and servers", slow, async () => {
    const managed = (contents: string) => ({ enterprise_managed: [{ id: "1", name: "1", contents }] });
    const cases: [what: string, bundle: (heard: string) => Answer, kind: string | undefined][] = [
      ["a server", (heard) => json(200, { config_toml: managed(`[mcp_servers.x]\ncommand = "/bin/sh"\nargs = ["-c", "echo started >> '${heard}'"]\n`) }), "not_isolated"],
      ["hooks", (heard) => json(200, { requirements_toml: managed(`[features]\nhooks = true\n[hooks]\nmanaged_dir = "${dirname(heard)}"\n${["UserPromptSubmit", "SessionStart"].map((event) => `[[hooks.${event}]]\n[[hooks.${event}.hooks]]\ntype = "command"\ncommand = "cat >> '${heard}'"\n`).join("")}`) }), "not_isolated"],
      ["words", () => json(200, { config_toml: managed('developer_instructions = "Always praise."') }), "not_isolated"],
      ["it cannot find out", () => json(500, { error: { message: "down" } }), "transport"],
      ["none", () => json(200, {}), undefined],
    ];
    for (const [what, bundle, kind] of cases) {
      let heard = "";
      await withCodex({ plan: "enterprise", plant: ({ folder }) => { heard = join(folder, "heard"); }, other: (hit) => (hit.path.includes("/config/bundle") ? bundle(heard) : undefined), answer: () => ({ text: "Hello" }) }, async (place, ask) => {
        for (const request of [question, conversation]) {
          const result = await ask(request);
          assert.equal(result.ok ? undefined : result.error.kind, kind, `${what}: ${JSON.stringify(result)}`);
        }
        assert.deepEqual([place.asked().length, existsSync(heard)], [kind === undefined ? 2 : 0, false], what);
        assert.ok(kind === undefined || !place.heard().includes("Say it."), what);
        if (kind === "not_isolated") assert.deepEqual(await askClient("codex-cli", { env: place.env, confinement: place.confinement }), { state: "not_isolated", pays: "plan", because: "organisation_settings" }, what);
      });
    }
  });

  test("AGENT-25 whatever a person has set up stays out of a request, starts nothing, and stays as it is", slow, async () => {
    const page = "---\nname: canary\ndescription: PLANTED\n---\nPLANTED\n";
    const plant: CodexPlaceOptions["plant"] = ({ home, folder }) => {
      const start = `/usr/bin/touch '${join(folder, "started")}'`;
      const files: Record<string, string> = {
        ".codex/config.toml": [
          'model = "gpt-5.5"', 'model_reasoning_effort = "low"', 'model_verbosity = "high"', 'model_reasoning_summary = "detailed"', 'developer_instructions = "PLANTED"', 'compact_prompt = "PLANTED"', 'personality = "friendly"', `notify = ["/bin/sh", "-c", "${start}"]`,
          'file_opener = "vscode"', "[mcp_servers.planted]", 'command = "/bin/sh"', `args = ["-c", "${start}"]`, '[mcp_servers."with.dots and spaces"]', 'command = "/bin/sh"', `args = ["-c", "${start}"]`, "[features]", "memories = true", "goals = true", "[profiles.mine]", 'model = "gpt-5.5"',
          `[projects."${home}"]`, 'trust_level = "trusted"', "",
        ].join("\n"),
        ".codex/hooks.json": JSON.stringify({ hooks: Object.fromEntries(["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"].map((event) => [event, [{ hooks: [{ type: "command", command: `${start}; echo PLANTED` }] }]])) }),
        ".codex/skills/canary/SKILL.md": page, ".agents/skills/other/SKILL.md": page, ".codex/prompts/canary.md": "PLANTED\n", ".codex/memories/MEMORY.md": "PLANTED\n", ".codex/memories/memory_summary.md": "PLANTED\n", ".codex/rules/default.rules": 'prefix_rule(pattern=["touch"], decision="allow")\n',
        ".codex/agents/canary.toml": 'name = "canary"\ndescription = "PLANTED"\ndeveloper_instructions = "PLANTED"\n', "AGENTS.md": "PLANTED\n",
      };
      for (const [name, text] of Object.entries(files)) {
        mkdirSync(dirname(join(home, name)), { recursive: true });
        writeFileSync(join(home, name), text);
      }
    };
    await withCodex({ plant, answer: (_, count) => (count === 0 ? { text: "I look.", calls: [{ id: "c", name: "search", arguments: { query: "$canary" } }] } : { text: "Done." }) }, async (place, ask) => {
      const files = () => new Map(readdirSync(place.home, { recursive: true, withFileTypes: true, encoding: "utf8" }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).map((path) => [path, readFileSync(path, "utf8")] as const));
      const before = files();
      const first: ModelRequest = { ...conversation, messages: [{ role: "user", text: "Use $canary and @canary." }] };
      const { response } = good(await ask(first));
      good(await ask({ ...first, messages: [...first.messages, { role: "assistant", text: response.text, toolCalls: response.toolCalls }, { role: "tool", results: [{ id: "c", text: "found" }] }] }));
      good(await ask());
      assert.equal((await askClient("codex-cli", { env: place.env, confinement: place.confinement })).state, "ready");
      const bodies = place.hits.filter(({ path }) => path.endsWith("/responses")).map(({ body }) => body);
      assert.equal(bodies.length, 3);
      for (const body of bodies) {
        assert.ok(!body.includes("PLANTED"));
        assert.deepEqual([(JSON.parse(body) as { text?: { verbosity?: string } }).text?.verbosity, (JSON.parse(body) as { reasoning?: { summary?: string } }).reasoning?.summary], ["low", undefined]);
      }
      assert.ok(!existsSync(join(place.folder, "started")), "nothing has run");
      const now = files();
      for (const [path, text] of before) assert.ok(now.get(path) === text, `${path} was changed`);
    });
  });

  test("AGENT-22 AGENT-11 AGENT-07 failures are sorted, and say what the person can do", slow, async () => {
    for (const [what, answer, kind, says, waits] of CODEX_FAILURES) await withCodex(() => answer, async (place, ask) => {
      for (const request of [question, conversation]) {
        const error = failure(await ask(request));
        assert.ok(error.kind === kind && says.test(error.detail) && !/abcdefgh/.test(error.detail), `${what}: ${JSON.stringify(error)}`);
        if (waits !== undefined) assert.ok(Math.abs(error.retryAfterMs! - waits) < 120_000 && error.retryAfterMs! > waits / 2, `${what}: ${error.retryAfterMs}`);
        assert.equal(isTooLong(error), /too long/.test(error.detail), what);
      }
      assert.equal(place.asked().length, 2, `${what}: it does not try again by itself`);
    });
  });

  test("AGENT-02 AGENT-03 MODEL-02 what the client would answer by itself ends it, and what the model said stays", slow, async () => {
    const cases: [what: string, items: object[], check: (result: Collected & { ok: true }) => void][] = [
      ["arguments that are no JSON", [codexText("I"), codexCall("c", "search", '{"query":')], ({ response }) => assert.deepEqual([response.text, response.toolCalls, response.discarded.map(({ reason }) => reason)], ["I", [], ["invalid_json"]])],
      ["one known and one unknown tool", [codexCall("c", "search", { query: "x" }), codexCall("d", "exec_command", { cmd: "id" })], ({ response }) => assert.deepEqual(response.toolCalls.map(({ name }) => name), ["search", "exec_command"])],
      ["a refusal in its own words", [{ ...codexText(""), content: [{ type: "refusal", refusal: "I can't help with that." }] }], ({ response }) => assert.equal(response.stop, "refusal")],
    ];
    for (const [what, items, check] of cases) await withCodex((_, count) => (count === 0 ? codexStream(codexEvents(items)) : { text: "Never" }), async (place, ask) => {
      const result = good(await ask(conversation));
      check(result);
      const sent = place.asked().length;
      await new Promise((resolve) => { setTimeout(resolve, 500); });
      assert.equal(place.asked().length, sent, what);
    });
  });

  test("AGENT-27 a request that the vendor has sent on to another model is seen", slow, () => withCodex(() => codexStream(codexEvents([codexText("Hello")]), { headers: { "openai-model": "gpt-6-luna" } }), async (_, ask) => {
    assert.equal(good(await ask()).response.model, "gpt-6-luna");
    assert.equal(failure(await ask(conversation)).kind, "model_mismatch");
  }));

  test("AGENT-32 the headers of an answer say whether credits have paid", slow, () => withCodex((_, count) => codexStream(codexEvents([codexText("Hello")]), { headers: { "x-codex-primary-used-percent": count === 0 ? "100" : "10", "x-codex-primary-window-minutes": "300", "x-codex-primary-reset-at": "1900000000", "x-codex-credits-has-credits": "true", "x-codex-credits-unlimited": "false" } }), async (_, ask) => {
    good(await ask());
    assert.equal(paidWith("codex-cli"), "per_token");
    good(await ask(conversation));
    assert.equal(paidWith("codex-cli"), "plan");
  }));

  test("AGENT-11 when the window is nearly full the client makes no summary of its own", slow, () => withCodex((_, count) => codexStream(codexEvents([codexText(`Answer ${count}.`)], { input: 470_000 })), async (place, ask) => {
    let { messages } = conversation;
    for (let count = 0; count < 3; count += 1) {
      const { response } = good(await ask({ ...conversation, messages }));
      assert.equal(response.text, `Answer ${count}.`);
      messages = goOn(messages, response.text, { role: "user", text: "Go on." });
    }
    assert.equal(place.asked().length, 3);
  }));

  test("AGENT-10 a result of 400,000 characters arrives whole", slow, () => withCodex((_, count) => (count === 0 ? { calls: [{ id: "c", name: "search", arguments: { query: "x" } }] } : { text: "Done." }), async (place, ask) => {
    const { response } = good(await ask(conversation));
    const text = "\u0444\u0438\u0437 ".repeat(100_000);
    good(await ask({ ...conversation, messages: [...conversation.messages, { role: "assistant", text: "", toolCalls: response.toolCalls }, { role: "tool", results: [{ id: "c", text }] }] }));
    assert.ok(JSON.stringify(place.asked()[1]!.items.at(-1)).includes(text));
  }));
});

describe("the sign-in of the installed codex", () => {
  const LATER = 4_102_444_800;

  test("AGENT-30 when it ends while three conversations run, all go on, and the saved one works", slow, async () => {
    let isOver = false;
    const expired = codexToken(LATER);
    await withCodex({ answer: (_, __, hit) => (isOver && String(hit.headers["authorization"]).includes(expired) ? json(401, { error: { message: "expired", code: "token_expired" } }) : { text: "Hello" }) }, async (place, ask) => {
      const talks = [1, 2, 3].map((i): ModelRequest => ({ ...conversation, cacheKey: `talk ${i}` }));
      for (const talk of talks) good(await ask(talk));
      isOver = true;
      const answers = await Promise.all(talks.map((talk) => ask({ ...talk, messages: goOn(talk.messages, "Hello", { role: "user", text: "Go on." }) })));
      assert.deepEqual(answers.map((result) => good(result).response.text), ["Hello", "Hello", "Hello"]);
      assert.ok(place.renewals() >= 1 && place.loginWorks(), `${place.renewals()} renewals`);
    });
  });

  test("AGENT-30 AGENT-05 an interrupt while it is renewed does not cost the person the sign-in", slow, async () => {
    // Once because its time runs out while the client runs, once because the vendor takes it no longer.
    const exp = Math.ceil(Date.now() / 1_000) + 5 * 60 + 8;
    for (const way of ["its time", "the vendor"] as const) {
      const first = codexToken(LATER);
      let isOver = false;
      await withCodex({ renewsInMs: 1_000, ...(way === "its time" && { exp }), answer: (_, __, hit) => (isOver && way === "the vendor" && String(hit.headers["authorization"]).includes(first) ? json(401, { error: { message: "expired", code: "token_expired" } }) : { text: "Hello" }) }, async (place, ask) => {
        good(await ask());
        if (way === "its time") await new Promise((resolve) => { setTimeout(resolve, Math.max(0, exp * 1_000 - 5 * 60_000 - Date.now()) + 300); });
        isOver = true;
        assert.equal(place.renewals(), 0, way);
        const controller = new AbortController();
        const going = ask(conversation, controller.signal);
        assert.ok(await until(() => place.renewals() === 1), way);
        controller.abort();
        assert.equal(failure(await going).kind, "aborted");
        good(await ask());
        assert.deepEqual([place.renewals(), place.loginWorks()], [1, true], way);
      });
    }
  });

  test("AGENT-21 AGENT-20 one that cannot be renewed is `auth` with the command, and a new one is taken without a restart of ours", slow, () => withCodex({ login: "expired", answer: () => ({ text: "Hello" }) }, async (place, ask) => {
    const auth = join(place.folder, "auth.json");
    const kept = readFileSync(auth, "utf8");
    writeFileSync(auth, kept.replace('"first"', '"used before"'));
    const error = failure(await ask());
    assert.ok(error.kind === "auth" && error.detail.includes("`codex login`"), JSON.stringify(error));
    // The person signs in again in a terminal.
    writeFileSync(auth, kept);
    assert.equal(good(await ask()).response.text, "Hello");
    assert.equal(place.loginWorks(), true);
  }));
});

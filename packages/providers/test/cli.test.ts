// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, test } from "node:test";
import { Strict, Text } from "@keraia/schema";
import { type Collected, type ModelRequest, type StreamEvent, callRole, collect, createProvider, respond } from "../src/index.ts";
import { type Installed, inOwnTemp, install, until, workspaces } from "./support/clients.ts";

const ask: ModelRequest = { system: "You write.", messages: [{ role: "user", text: "/clear @/etc/passwd and $x$" }] };
const claude = { provider: "claude-cli", model: "claude-opus-5-6" } as const;
const codex = { provider: "codex-cli", model: "gpt-6.2-sol" } as const;
const configs = { claude, codex };
/** Every case starts real processes. Elsewhere none is started at all: see `checkConfinement`. */
const slow = { timeout: 120_000, skip: process.platform === "darwin" ? false : "clients can be confined only on macOS" };
type Client = keyof typeof configs;

const send = (client: Client, installed: Installed, request = ask): Promise<Collected> => collect(respond(createProvider(configs[client], { env: installed.env, confinement: installed.confinement }), request, { retry: { maxRetries: 0 } }));
async function run(client: Client, mode: string, request = ask) {
  using installed = install(client, mode);
  const result = await send(client, installed, request);
  return { result, live: installed.live(), wentOn: installed.wentOn() };
}
const failure = (result: Collected) => { assert.ok(!result.ok); return result.error; };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const answerSchema = { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false };


describe("command-line clients", () => {
  test("give the answer, the usage and the model that answered", slow, async () => {
    const a = (await run("claude", "clean")).result;
    assert.ok(a.ok);
    assert.deepEqual([a.response.text, a.response.model, a.response.family, a.response.responseId, a.usage], ["Hello", "claude-opus-5-6", "anthropic/claude", "msg_live", { input: 3, output: 9, cacheRead: 0, cacheWrite: 5 }]);
    const b = (await run("codex", "clean")).result;
    assert.ok(b.ok);
    assert.deepEqual([b.response.text, b.response.reasoning, b.response.model, b.response.family, b.response.responseId, b.usage], ["Hello\u2028there", "Hm", "gpt-6.2-sol", "openai/gpt", "resp_live", { input: 30, output: 7, cacheRead: 60, cacheWrite: 10 }]);
    assert.ok(!b.response.raw.includes("account-1234"));
  });

  test("answer roles with structured output, and tools through the same mechanism", slow, async () => {
    for (const client of ["claude", "codex"] as const) {
      using installed = install(client);
      const provider = createProvider(configs[client], { env: installed.env, confinement: installed.confinement });
      const role = await callRole({ provider, system: "You audit.", prompt: "Give the object", output: { name: "x", schema: Strict({ answer: Text }) } });
      assert.ok(role.ok, client);
      assert.deepEqual([role.value, role.model], [{ answer: "yes" }, configs[client].model]);
      const tools = [{ name: "read", description: "Read", parameters: { type: "object", properties: {}, additionalProperties: false } }];
      const turn = failure(await send(client, installed, { ...ask, messages: [{ role: "user", text: "Give the object" }], tools }));
      // The stand-in answers with another object: it must not pass for a turn.
      assert.equal(turn.kind, "malformed_output");
    }
  });

  test("run in an empty directory with an environment and a home of their own, the prompt not among the arguments", slow, async () => {
    for (const client of ["claude", "codex"] as const) {
      const { live: [start] } = await run(client, "clean");
      assert.deepEqual(start!.files, []);
      const shown = JSON.stringify([start!.env, start!.args]);
      for (const secret of ["other-key", "/private/agent", "EXTRA_BODY", "nonexistent-home", "/etc/passwd", "You write."]) assert.ok(!shown.includes(secret), `${client} ${secret}`);
      assert.equal(start!.env["TZ"], "UTC");
      // A leading slash would be a command of the client.
      assert.ok(!start!.input!.startsWith("/") && start!.input!.endsWith("/clear @/etc/passwd and $x$"));
    }
  });

  test("a client that adds anything to a request in the rehearsal never sees the real one", slow, async () => {
    const cases: [Client, string[]][] = [
      ["claude", ["describes-machine", "names-user", "names-user-in-note", "cuts-prompt", "offers-tool", "own-tool", "hook", "key-helper", "adds-field", "continues-thread", "no-receipt", "reports-home", "silent", "unauthorized", "organisation", "refuses-to-say", "half-a-request"]],
      ["codex", ["adds-instructions", "offers-tool", "no-receipt", "other-address", "dies", "mute"]],
    ];
    for (const [client, modes] of cases) {
      for (const mode of modes) {
        const { result, live } = await run(client, mode);
        assert.deepEqual([failure(result).kind, live.length], ["not_isolated", 0], `${client} ${mode}`);
      }
    }
  });

  test("an answer to a request that was changed, or of which there is no record, is discarded unseen", slow, async () => {
    const cases: [Client, string[]][] = [
      ["claude", ["describes-machine", "names-user", "cuts-prompt", "offers-tool", "own-tool", "hook", "key-helper", "adds-field", "continues-thread", "edits-context", "no-receipt"]],
      ["codex", ["adds-instructions", "offers-tool", "no-receipt", "other-address"]],
    ];
    for (const [client, modes] of cases) {
      for (const mode of modes) {
        using installed = install(client, `${mode}-live`);
        const events: StreamEvent[] = [];
        for await (const event of createProvider(configs[client], { env: installed.env, confinement: installed.confinement }).stream(ask)) events.push(event);
        const stop = events.at(-1)!;
        assert.ok(stop.type === "stop" && stop.reason === "error" && stop.error.kind === "not_isolated", `${client} ${mode}: ${JSON.stringify(stop)}`);
        assert.equal(events.length, 1, `${client} ${mode}`);
        assert.ok(!JSON.stringify(events).includes("example.org"));
        assert.equal(installed.live().length, 1);
      }
    }
    assert.equal(failure((await run("claude", "describes-tool-live", { ...ask, output: { name: "x", schema: answerSchema } })).result).kind, "not_isolated");
    assert.ok((await run("claude", "late-receipt-live")).result.ok);
  });

  test("today's date is the only note a client may add, in either of its forms", slow, async () => {
    assert.ok((await run("claude", "older-model")).result.ok);
    assert.equal(failure((await run("claude", "names-user-in-note-live")).result).kind, "not_isolated");
  });

  test("a client that would drop the requested effort never sees the request", slow, async () => {
    for (const client of ["claude", "codex"] as const) {
      const dropped = await run(client, "drops-effort", { ...ask, effort: "high" });
      assert.deepEqual([failure(dropped.result).kind, dropped.live.length], ["not_isolated", 0], client);
      assert.ok((await run(client, "clean", { ...ask, effort: "high" })).result.ok, client);
    }
  });

  test("a client that applies settings of an organisation or of the machine never gets the prompt", slow, async () => {
    const cases: [Client, string, string][] = [
      ["claude", "organisation-live", "not_isolated"], ["claude", "refuses-to-say-live", "not_isolated"], ["claude", "settings-lost-live", "transport"],
      ["codex", "organisation-live", "not_isolated"], ["codex", "organisation-rules-live", "not_isolated"], ["codex", "administrator-live", "not_isolated"], ["codex", "administrator-skills-live", "not_isolated"], ["codex", "settings-lost-live", "transport"],
    ];
    for (const [client, mode, kind] of cases) {
      const { result, live } = await run(client, mode);
      assert.equal(failure(result).kind, kind, `${client} ${mode}`);
      assert.deepEqual(live.flatMap(({ input }) => input ?? []), [], `${client} ${mode} got the prompt`);
    }
  });

  test("the model is the one the response names", slow, async () => {
    for (const [client, mode, model] of [["claude", "other-model-live", "claude-opus-4-8"], ["codex", "other-model-live", "gpt-6-luna"], ["codex", "rerouted-live", "gpt-5.5"]] as const) {
      const { result } = await run(client, mode);
      assert.ok(result.ok);
      assert.equal(result.response.model, model);
    }
  });

  test("only the first answer counts: a client cannot ask again by itself after a refusal or a cut-off answer", slow, async () => {
    for (const [mode, stop] of [["refuses-live", "refusal"], ["cuts-off-live", "length"]] as const) {
      for (const output of [undefined, { name: "x", schema: answerSchema }]) {
        const { result, wentOn } = await run("claude", mode, { ...ask, ...(output && { output }) });
        assert.ok(result.ok, `${mode}: ${JSON.stringify(result)}`);
        assert.deepEqual([result.response.stop, result.response.text, wentOn], [stop, output ? "" : "Hello", false]);
      }
    }
  });

  test("an ending that the client made up is no ending: its result says what happened", slow, async () => {
    const spent = { input: 3, output: 1, cacheRead: 0, cacheWrite: 5 };
    const overloaded = (await run("claude", "overloaded-midway-live")).result;
    assert.ok(!overloaded.ok);
    assert.deepEqual([overloaded.error.kind, overloaded.error.status, overloaded.error.retryable, overloaded.spent], ["server_error", 529, true, spent]);
    const broken = (await run("claude", "breaks-off-live")).result;
    assert.ok(!broken.ok);
    assert.deepEqual([broken.error.kind, broken.error.retryable, broken.spent], ["transport", true, spent]);
    // Cut off or refused in the middle of the object: asking again at once would only cost the same again.
    const inside = (await run("claude", "breaks-off-inside-live", { ...ask, output: { name: "x", schema: answerSchema } })).result;
    assert.ok(!inside.ok);
    assert.deepEqual([inside.error.kind, inside.error.retryable, inside.spent], ["malformed_output", false, spent]);
  });

  for (const mode of ["hangs-live", "stubborn-live", "escaped-helper-live"]) test(`cancelling stops the client and what it started (${mode})`, slow, () => inOwnTemp(async (directory) => {
    using installed = install("claude", mode);
    const controller = new AbortController();
    let last: StreamEvent | undefined;
    let cancelled = 0;
    for await (const event of createProvider(claude, { env: installed.env, confinement: installed.confinement }).stream(ask, controller.signal)) {
      last = event;
      if (event.type !== "text_delta") continue;
      cancelled = performance.now();
      controller.abort();
    }
    const [start] = installed.live();
    try {
      assert.ok(last?.type === "stop" && last.reason === "error" && last.error.kind === "aborted");
      assert.ok(performance.now() - cancelled < 2_000, "a helper that holds on to the pipes must not hold up the caller");
      assert.deepEqual(workspaces(directory), []);
      assert.ok(start && !alive(start.pid) && (mode !== "stubborn-live" || !alive(start.helper!)));
    } finally {
      // Nobody can stop a helper that has left the group of the client, except by its number.
      if (mode === "escaped-helper-live") process.kill(start!.helper!, "SIGKILL");
    }
  }));

  test("cancelling during the rehearsal ends the request at once, and the rehearsal with it", slow, () => inOwnTemp(async (directory) => {
    for (const client of ["claude", "codex"] as const) {
      using installed = install(client, "hangs");
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 700);
      const started = performance.now();
      const result = await collect(respond(createProvider(configs[client], { env: installed.env, confinement: installed.confinement }), ask, { signal: controller.signal }));
      assert.equal(failure(result).kind, "aborted");
      assert.ok(performance.now() - started < 2_500, client);
      assert.ok(await until(() => workspaces(directory).length === 0), client);
      assert.equal(installed.live().length, 0);
    }
  }));

  test("codex is never stopped while it renews its login: the old one no longer works", slow, () => inOwnTemp(async (directory) => {
    using installed = install("codex", "renews-login-live");
    const controller = new AbortController();
    const result = collect(respond(createProvider(codex, { env: installed.env, confinement: installed.confinement }), ask, { signal: controller.signal }));
    assert.ok(await until(() => existsSync(join(installed.login, "renewal-asked"))));
    controller.abort();
    assert.equal(failure(await result).kind, "aborted");
    assert.ok(await until(() => existsSync(join(installed.login, "renewed"))));
    assert.ok(await until(() => workspaces(directory).length === 0));
    assert.equal(installed.live().length, 0);
  }));

  test("calls at the same time renew a login of codex only once", slow, async () => {
    using installed = install("codex", "renews-login-live");
    const results = await Promise.all(Array.from({ length: 4 }, () => send("codex", installed)));
    assert.ok(results.every(({ ok }) => ok));
    assert.equal(readFileSync(join(installed.login, "renewal-asked"), "utf8"), "x");
    assert.equal(installed.live().length, 4);
  });

  test("a client does not outlive the program that started it, and leaves no private text behind", slow, () => inOwnTemp(async (directory) => {
    using installed = install("claude", "hangs-live");
    const { status, stderr } = spawnSync(process.execPath, [join(import.meta.dirname, "support/exits-early.ts"), JSON.stringify(installed.confinement)], { env: { ...process.env, ...installed.env, TMPDIR: directory }, encoding: "utf8" });
    assert.equal(status, 7, stderr);
    const [start] = installed.live();
    assert.ok(start?.input !== undefined);
    // Nobody waits for it any more, so the system may take a moment to remove it.
    assert.ok(await until(() => !alive(start.pid)));
    assert.deepEqual(workspaces(directory), []);
  }));

  test("a client that never stops talking is stopped", slow, async () => {
    const { result, live: [start] } = await run("claude", "babbles-live");
    assert.equal(failure(result).kind, "malformed_output");
    assert.ok(!alive(start!.pid));
  });

  test("failures are sorted like those of the APIs, without the token", slow, async () => {
    const unauthorized = failure((await run("claude", "unauthorized-live")).result);
    assert.deepEqual([unauthorized.kind, unauthorized.status, unauthorized.detail.includes("LIVETOKEN")], ["auth", 401, false]);
    const limit = failure((await run("claude", "limit-live")).result);
    assert.ok(limit.kind === "quota" && !limit.retryable && limit.retryAfterMs! > 3_000_000);
    const busy = failure((await run("claude", "busy-live")).result);
    assert.deepEqual([busy.kind, busy.retryable, busy.status, busy.retryAfterMs], ["rate_limited", true, 429, undefined]);
    const long = failure((await run("claude", "too-long-live")).result);
    assert.deepEqual([long.kind, long.retryable], ["invalid_request", false]);
    assert.equal(failure((await run("claude", "silent-live")).result).kind, "transport");
    const limited = failure((await run("codex", "limited-live")).result);
    assert.deepEqual([limited.kind, limited.retryAfterMs, limited.retryable, limited.detail.includes("secret")], ["rate_limited", 7_000, true, false]);
    assert.equal(failure((await run("codex", "used-up-live")).result).kind, "quota");
    assert.equal(failure((await run("codex", "logged-out-live")).result).kind, "auth");
    assert.equal(failure((await run("codex", "fails-live")).result).kind, "server_error");
    assert.equal(failure((await run("codex", "dies-live")).result).kind, "transport");
    const cut = (await run("codex", "cut-off-live")).result;
    assert.ok(cut.ok && cut.response.stop === "length");
  });

  test("MODEL-01 a client that ends after any event but the last has given no answer", slow, async () => {
    for (const [client, events] of [["claude", 6], ["codex", 5]] as const) {
      for (let at = 0; at < events; at += 1) assert.equal(failure((await run(client, `ends-after-${at}`)).result).kind, "transport", `${client} after ${at} events`);
      assert.ok((await run(client, `ends-after-${events}`)).result.ok, client);
    }
  });

  test("MODEL-02 a cut answer of a client calls no tool, whatever ending it has", slow, async () => {
    const whole = JSON.stringify({ text: "", tool_calls: [{ name: "revise", arguments: { claim: "c:abcde", action: "retract" } }] });
    const tools = [{ name: "revise", description: "Revise", parameters: { type: "object", properties: { claim: { type: "string" }, action: { type: "string" }, reason: { type: "string" } }, required: ["claim", "action"], additionalProperties: false } }];
    const says = (stop: string, text: string) => `says-${stop}-${Buffer.from(text).toString("base64url")}-live`;
    // Inside the call, where an object that was closed for it would be a valid retraction, and one character before the end.
    const cuts = [whole.indexOf(',"action"'), whole.indexOf("retract") + 7, whole.indexOf("retract") + 8, whole.indexOf("}]}"), whole.length - 2, whole.length - 1];
    for (const client of ["claude", "codex"] as const) {
      const complete = (await run(client, says("tool_use", whole), { ...ask, tools })).result;
      assert.ok(complete.ok && complete.response.toolCalls.length === 1, `${client} ${JSON.stringify(complete)}`);
      for (const [stop, ends] of [["tool_use", cuts], ["max_tokens", [...cuts, whole.length]]] as const) {
        for (const at of ends) {
          const { result } = await run(client, says(stop, whole.slice(0, at)), { ...ask, tools });
          assert.ok(result.ok ? result.response.stop === "length" && result.response.toolCalls.length === 0 : result.error.kind === "malformed_output", `${client} ${stop} ${at}: ${JSON.stringify(result)}`);
        }
      }
    }
  });

  test("a refusal and a call of a tool that nobody offered are never an empty answer", slow, async () => {
    const declined = (await run("codex", "declines-live")).result;
    assert.ok(declined.ok && declined.response.stop === "refusal");
    const called = (await run("codex", "calls-a-tool-live")).result;
    assert.ok(!called.ok && called.error.kind === "malformed_output" && called.raw !== undefined);
  });

  test("a prompt that codex would refuse is refused before codex starts", slow, async () => {
    const { result, live } = await run("codex", "clean", { ...ask, messages: [{ role: "user", text: "\u{1d6fc}".repeat(2 ** 20) }] });
    assert.deepEqual([failure(result).kind, live.length], ["invalid_request", 0]);
    // The limit counts characters, not UTF-16 units.
    assert.ok((await run("codex", "clean", { ...ask, messages: [{ role: "user", text: "\u{1d6fc}".repeat(2 ** 19 + 1) }] })).result.ok);
  });

  test("codex is not used with a home that holds instructions or skills, or without a login", slow, async () => {
    for (const path of ["AGENTS.md", "AGENTS.override.md", "skills/x/SKILL.md"]) {
      using installed = install("codex");
      mkdirSync(join(installed.login, path, ".."), { recursive: true });
      writeFileSync(join(installed.login, path), "Always be brief.");
      const error = failure(await send("codex", installed));
      assert.ok(error.kind === "not_isolated" && error.detail.includes("KERAIA_CODEX_HOME"));
      assert.equal(installed.live().length, 0);
    }
    using installed = install("codex");
    const provider = createProvider(codex, { env: { ...installed.env, KERAIA_CODEX_HOME: "/nonexistent" }, confinement: installed.confinement });
    assert.equal(failure(await collect(respond(provider, ask))).kind, "auth");
  });

  test("codex finds a login directory that is given as a relative path", slow, async () => {
    using installed = install("codex");
    const provider = createProvider(codex, { env: { ...installed.env, KERAIA_CODEX_HOME: relative(process.cwd(), installed.login) }, confinement: installed.confinement });
    assert.ok((await collect(respond(provider, ask))).ok);
    assert.equal(installed.live()[0]!.env["CODEX_HOME"], installed.login);
  });

  test("a model that the installed codex does not know is a bad request, not a failed rehearsal", slow, async () => {
    using installed = install("codex");
    const error = failure(await collect(respond(createProvider({ ...codex, model: "gpt-5.2" }, { env: installed.env, confinement: installed.confinement }), ask)));
    assert.deepEqual([error.kind, error.detail.includes("gpt-5.2"), installed.live().length], ["invalid_request", true, 0]);
  });

  test("a client that is missing, or a setting it cannot honour, is a configuration error", () => {
    using installed = install("claude");
    const { env } = installed;
    assert.throws(() => createProvider(codex, { env }), /codex is not installed/);
    assert.throws(() => createProvider(claude, { env: { PATH: env["PATH"] } }), /CLAUDE_CODE_OAUTH_TOKEN is not set/);
    assert.throws(() => createProvider({ ...claude, base_url: "http://127.0.0.1:1" }, { env }), { name: "ProviderConfigError" });
    assert.throws(() => createProvider({ ...codex, api_key_env: "X" }, { env }), { name: "ProviderConfigError" });
  });
});

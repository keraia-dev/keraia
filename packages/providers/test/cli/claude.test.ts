// SPDX-License-Identifier: AGPL-3.0-only

// Claude Code with a stand-in that misbehaves on demand (support/stand-in-claude.ts): one question, and an agent in step
// with our loop. The installed one is tried in claude-installed.test.ts.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { Strict, Text } from "@keraia/schema";
import { isTooLong } from "../../../host/src/loop/epoch.ts";
import { isolationOfClaude, openClaude } from "../../src/cli/claude-agent.ts";
import { clientConfinement } from "../../src/cli/claude-client.ts";
import type { AgentLink, Release } from "../../src/cli/link.ts";
import { notePaid } from "../../src/cli/status.ts";
import { type Collected, type ModelRequest, type ProviderFailure, type StreamEvent, callRole, collect, createProvider, paidWith, respond } from "../../src/index.ts";
import type { RawEvent } from "../../src/stream.ts";
import { systemTime } from "../../src/time.ts";
import { type Installed, inOwnTemp, install, until, workspaces } from "../support/clients.ts";
import { type Answer, json, sse } from "../support/server.ts";
import { type Hit, type Vendor, vendor } from "../support/vendor.ts";

const claude = { provider: "claude-cli", model: "claude-opus-5-6" } as const;
const ask: ModelRequest = { system: "You write.", messages: [{ role: "user", text: "/clear @/etc/passwd and $x$" }] };
const answerSchema = { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false };
const inJson: ModelRequest = { ...ask, output: { name: "x", schema: answerSchema } };
/** Every case starts real processes. Elsewhere none is started at all: see `checkConfinement`. */
const slow = { timeout: 120_000, skip: process.platform === "darwin" ? false : "clients can be confined only on macOS" };
const never = new AbortController().signal;

const send = (installed: Installed, request = ask, env = installed.env): Promise<Collected> => collect(respond(createProvider(claude, { env, confinement: installed.confinement }), request, { retry: { maxRetries: 0 } }));
async function run(mode: string, request = ask) {
  using installed = install("claude", mode);
  const result = await send(installed, request);
  return { result, live: installed.live(), wentOn: installed.wentOn() };
}
const failure = (result: Collected): ProviderFailure => { assert.ok(!result.ok, JSON.stringify(result)); return result.error; };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** A home in which somebody has signed in: the client reads the address there. */
function homeOf(address: string): { home: string } & Disposable {
  const home = mkdtempSync(join(tmpdir(), "keraia-test-home-"));
  writeFileSync(join(home, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: address } }));
  return { home, [Symbol.dispose]: () => rmSync(home, { recursive: true, force: true }) };
}

describe("a question to claude", () => {
  test("gives the answer, the usage and the model that answered", slow, async () => {
    const { result } = await run("clean");
    assert.ok(result.ok, JSON.stringify(result));
    assert.deepEqual([result.response.text, result.response.model, result.response.family, result.response.responseId, result.usage], ["Hello", "claude-opus-5-6", "anthropic/claude", "msg_live", { input: 3, output: 9, cacheRead: 0, cacheWrite: 5 }]);
  });

  test("gives roles an answer of the right shape", slow, async () => {
    using installed = install("claude");
    const role = await callRole({ provider: createProvider(claude, { env: installed.env, confinement: installed.confinement }), system: "You audit.", prompt: "Give the object", output: { name: "x", schema: Strict({ answer: Text }) } });
    assert.ok(role.ok);
    assert.deepEqual([role.value, role.model], [{ answer: "yes" }, claude.model]);
  });

  test("AGENT-29 AGENT-23 no token, no key and nothing else of the person's environment reaches it", slow, async () => {
    using installed = install("claude");
    using person = homeOf("someone@example.org");
    const secrets = { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-IGNORED", ANTHROPIC_API_KEY: "sk-ant-api03-IGNORED", ANTHROPIC_AUTH_TOKEN: "auth-IGNORED", ANTHROPIC_BASE_URL: "https://IGNORED.example.org", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_EXTRA_BODY: '{"IGNORED":1}', OPENAI_API_KEY: "sk-IGNORED", SSH_AUTH_SOCK: "/private/IGNORED" };
    const result = await send(installed, ask, { ...installed.env, ...secrets, HOME: person.home, CLAUDE_CONFIG_DIR: join(person.home, "own"), TZ: "Pacific/IGNORED" });
    assert.ok(result.ok, JSON.stringify(result));
    const [start] = installed.live();
    assert.ok(!JSON.stringify(start).includes("IGNORED"));
    assert.deepEqual([start!.env["HOME"], start!.env["CLAUDE_CONFIG_DIR"], start!.env["TZ"], start!.env["CLAUDE_AGENT_SDK_CLIENT_APP"]], [person.home, join(person.home, "own"), "UTC", "keraia/0.1.0"]);
    for (const name of Object.keys(start!.env)) assert.match(name, /^(PATH|HOME|TMPDIR|TZ|LANG|TERM|PWD|SHLVL|OLDPWD|_|__CF_USER_TEXT_ENCODING|OTEL_LOG_RAW_API_BODIES|MAX_STRUCTURED_OUTPUT_RETRIES|DISABLE_\w+|CLAUDE_CONFIG_DIR|CLAUDE_CODE_(DISABLE|MAX)_\w+|CLAUDE_CODE_ENABLE_TELEMETRY|CLAUDE_AGENT_SDK_CLIENT_APP)$/);
  });

  test("runs in an empty directory, and the prompt is not among its arguments", slow, async () => {
    const { live: [start] } = await run("clean");
    assert.deepEqual(start!.files, []);
    const shown = JSON.stringify([start!.env, start!.args]);
    for (const text of ["/etc/passwd", "You write."]) assert.ok(!shown.includes(text), text);
    // A leading slash would be a command of the client.
    assert.ok(!start!.input!.startsWith("/") && start!.input!.endsWith("/clear @/etc/passwd and $x$"));
  });

  test("AGENT-26 a client that adds anything to a request in the rehearsal never sees the real one", slow, async () => {
    for (const mode of [
      "describes-machine", "names-user", "names-user-in-note", "words-in-address", "cuts-prompt", "offers-tool", "own-tool", "hook", "lists-a-hook", "foreign-server", "key-helper", "other-service", "adds-field", "continues-thread", "no-receipt", "reports-home", "silent", "unauthorized",
      "organisation", "refuses-to-say", "half-a-request",
    ]) {
      const { result, live } = await run(mode);
      assert.deepEqual([failure(result).kind, live.length], ["not_isolated", 0], mode);
    }
  });

  test("AGENT-34 a rehearsal never reaches a keychain of this computer", slow, async () => {
    assert.equal(clientConfinement({}, { url: "http://127.0.0.1:1" }).keychain, false);
    const { result, live } = await run("looks-for-keychains");
    assert.deepEqual([failure(result).kind, live.map(({ files }) => files)], ["not_isolated", []], "the stand-in answers only if it finds the folder of the keychains closed");
  });

  test("an answer to a request that was changed, or of which there is no record, is discarded unseen", slow, async () => {
    for (const mode of ["describes-machine", "names-user", "cuts-prompt", "offers-tool", "own-tool", "hook", "key-helper", "adds-field", "continues-thread", "edits-context", "no-receipt"]) {
      using installed = install("claude", `${mode}-live`);
      const events: StreamEvent[] = [];
      for await (const event of createProvider(claude, { env: installed.env, confinement: installed.confinement }).stream(ask)) events.push(event);
      const stop = events.at(-1)!;
      assert.ok(stop.type === "stop" && stop.reason === "error" && stop.error.kind === "not_isolated", `${mode}: ${JSON.stringify(stop)}`);
      assert.equal(events.length, 1, mode);
      assert.ok(!JSON.stringify(events).includes("example.org"));
      assert.equal(installed.live().length, 1);
    }
    assert.equal(failure((await run("describes-tool-live", inJson)).result).kind, "not_isolated");
    assert.ok((await run("late-receipt-live")).result.ok);
  });

  test("only the date and the account's address may be added, each in its own words", slow, async () => {
    using person = homeOf("someone@example.org");
    for (const [mode, isFine] of [["clean", true], ["older-model", true], ["words-in-address-live", false], ["names-user-in-note-live", false]] as const) {
      using installed = install("claude", mode);
      const result = await send(installed, ask, { ...installed.env, HOME: person.home });
      assert.equal(result.ok || result.error.kind, isFine || "not_isolated", mode);
    }
  });

  test("a client that would drop the requested effort never sees the request", slow, async () => {
    const dropped = await run("drops-effort", { ...ask, effort: "high" });
    assert.deepEqual([failure(dropped.result).kind, dropped.live.length], ["not_isolated", 0]);
    assert.ok((await run("clean", { ...ask, effort: "high" })).result.ok);
  });

  test("AGENT-24 AGENT-25 a client that applies anything foreign never gets the prompt", slow, async () => {
    for (const [mode, kind] of [["organisation-live", "not_isolated"], ["refuses-to-say-live", "not_isolated"], ["lists-a-hook-live", "not_isolated"], ["foreign-server-live", "not_isolated"], ["key-helper-live", "not_isolated"], ["other-service-live", "not_isolated"], ["settings-lost-live", "transport"]] as const) {
      const { result, live } = await run(mode);
      assert.equal(failure(result).kind, kind, mode);
      assert.deepEqual(live.flatMap(({ input }) => input ?? []), [], `${mode} got the prompt`);
    }
  });

  test("the model is the one the response names", slow, async () => {
    const { result } = await run("other-model-live");
    assert.ok(result.ok);
    assert.equal(result.response.model, "claude-opus-4-8");
  });

  test("only the first answer counts: a client cannot ask again by itself after a refusal or a cut-off answer", slow, async () => {
    for (const [mode, stop] of [["refuses-live", "refusal"], ["cuts-off-live", "length"]] as const) {
      for (const request of [ask, inJson]) {
        const { result, wentOn } = await run(mode, request);
        assert.ok(result.ok, `${mode}: ${JSON.stringify(result)}`);
        assert.deepEqual([result.response.stop, result.response.text, wentOn], [stop, request.output ? "" : "Hello", false]);
      }
    }
  });

  test("an ending that the client made up is no ending: its result says what happened", slow, async () => {
    const spent = { input: 3, output: 1, cacheRead: 0, cacheWrite: 5 };
    const overloaded = (await run("overloaded-midway-live")).result;
    assert.ok(!overloaded.ok);
    assert.deepEqual([overloaded.error.kind, overloaded.error.status, overloaded.error.retryable, overloaded.spent], ["server_error", 529, true, spent]);
    const broken = (await run("breaks-off-live")).result;
    assert.ok(!broken.ok);
    assert.deepEqual([broken.error.kind, broken.error.retryable, broken.spent], ["transport", true, spent]);
    // Cut off or refused in the middle of the object: asking again at once would only cost the same again.
    const inside = (await run("breaks-off-inside-live", inJson)).result;
    assert.ok(!inside.ok);
    assert.deepEqual([inside.error.kind, inside.error.retryable, inside.spent], ["malformed_output", false, spent]);
  });

  for (const mode of ["hangs-live", "stubborn-live", "escaped-helper-live"]) test(`cancelling stops the client and what it started (${mode})`, slow, () => inOwnTemp(async (directory) => {
    using installed = install("claude", mode);
    const controller = new AbortController();
    let last: StreamEvent | undefined;
    for await (const event of createProvider(claude, { env: installed.env, confinement: installed.confinement }).stream(ask, controller.signal)) {
      last = event;
      if (event.type === "text_delta") controller.abort();
    }
    const [start] = installed.live();
    try {
      assert.ok(last?.type === "stop" && last.reason === "error" && last.error.kind === "aborted");
      // One that does not end when it is asked gets some seconds: it could be saving a login.
      assert.ok(await until(() => workspaces(directory).length === 0) || await until(() => workspaces(directory).length === 0));
      assert.ok(start && !alive(start.pid) && (mode !== "stubborn-live" || !alive(start.helper!)));
    } finally {
      // Nobody can stop a helper that has left the group of the client, except by its number.
      if (mode === "escaped-helper-live") process.kill(start!.helper!, "SIGKILL");
    }
  }));

  test("cancelling during the rehearsal ends the request at once, and the rehearsal with it", slow, () => inOwnTemp(async (directory) => {
    using installed = install("claude", "hangs");
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 700);
    const started = performance.now();
    const result = await collect(respond(createProvider(claude, { env: installed.env, confinement: installed.confinement }), ask, { signal: controller.signal }));
    assert.equal(failure(result).kind, "aborted");
    assert.ok(performance.now() - started < 6_000);
    assert.ok(await until(() => workspaces(directory).length === 0) || await until(() => workspaces(directory).length === 0));
    assert.equal(installed.live().length, 0);
  }));

  test("a client does not outlive the program that started it, and leaves no private text behind", slow, () => inOwnTemp(async (directory) => {
    using installed = install("claude", "hangs-live");
    const { status, stderr } = spawnSync(process.execPath, [join(import.meta.dirname, "../support/exits-early.ts"), JSON.stringify(installed.confinement)], { env: { ...process.env, ...installed.env, TMPDIR: directory }, encoding: "utf8" });
    assert.equal(status, 7, stderr);
    const [start] = installed.live();
    assert.ok(start?.input !== undefined);
    // Nobody waits for it any more, so the system may take a moment to remove it.
    assert.ok(await until(() => !alive(start.pid)));
    assert.ok(await until(() => workspaces(directory).length === 0));
  }));

  test("AGENT-07 a client that never stops talking is stopped", slow, async () => {
    const { result, live: [start] } = await run("babbles-live");
    assert.equal(failure(result).kind, "malformed_output");
    assert.ok(!alive(start!.pid));
  });

  test("AGENT-22 AGENT-21 AGENT-20 failures are sorted like those of the APIs, and say what the person can do", slow, async () => {
    const limit = failure((await run("limit-live")).result);
    assert.ok(limit.kind === "quota" && !limit.retryable && limit.retryAfterMs! > 3_000_000, JSON.stringify(limit));
    assert.match(limit.detail, /used up until \d{4}-\d{2}-\d{2}T/);
    const busy = failure((await run("busy-live")).result);
    assert.deepEqual([busy.kind, busy.retryable, busy.status, busy.retryAfterMs], ["rate_limited", true, 429, undefined]);
    for (const mode of ["signed-out-live", "unauthorized-live", "login-ended-live"]) {
      const { result, live } = await run(mode);
      const error = failure(result);
      assert.deepEqual([error.kind, error.retryable, error.detail.includes("LIVETOKEN")], ["auth", false, false], mode);
      assert.match(error.detail, /Run `claude auth login` in a terminal/, mode);
      assert.equal(live[0]!.input === undefined, mode === "signed-out-live", `${mode}: the prompt`);
    }
    assert.equal(failure((await run("silent-live")).result).kind, "transport");
  });

  test("AGENT-11 a prompt that is too long fails in words after which our loop begins a new epoch", slow, async () => {
    const error = failure((await run("too-long-live")).result);
    assert.deepEqual([error.kind, error.retryable, isTooLong(error)], ["invalid_request", false, true], error.detail);
  });

  test("AGENT-23 a client that turns out to be paid by a key gets no prompt before the person has seen it", slow, async () => {
    notePaid("claude-cli", "plan");
    const { result, live } = await run("by-key-live");
    const error = failure(result);
    assert.deepEqual([error.kind, live[0]!.input, paidWith("claude-cli")], ["auth", undefined, "per_token"]);
    assert.match(error.detail, /charge you per use\. Nothing was sent/);
    // The gate of the settings lets the next call start only when the person has seen `per_token`.
    assert.ok((await run("by-key-live")).result.ok);
    assert.ok((await run("clean", inJson)).result.ok);
    assert.equal(paidWith("claude-cli"), "plan", "the answer said that the plan has paid");
    assert.equal(failure((await run("says-no-plan-live")).result).kind, "auth");
    notePaid("claude-cli", "plan");
  });

  test("AGENT-32 an answer that was paid with credits is used, and noted until an answer says something else", slow, async () => {
    notePaid("claude-cli", "plan");
    // Without a schema the client ends before it says this, so there the next answer of another kind has to.
    assert.ok((await run("credits-live", inJson)).result.ok);
    assert.equal(paidWith("claude-cli"), "per_token");
    assert.equal(failure((await run("silent-live")).result).kind, "transport");
    assert.equal(paidWith("claude-cli"), "per_token", "a start alone says nothing about it");
    assert.ok((await run("clean", inJson)).result.ok);
    assert.equal(paidWith("claude-cli"), "plan");
  });

  test("AGENT-28 the address of the account leaves in nothing: not in an answer, not in an error", slow, async () => {
    const address = "Someone.Else+1@Example.org";
    using person = homeOf(address);
    const said = `Write to someone.else+1@example.org or SOMEONE.ELSE+1@EXAMPLE.ORG.`;
    for (const mode of [`says-end_turn-${Buffer.from(said).toString("base64url")}-live`, "names-user-in-error-live"]) {
      using installed = install("claude", mode);
      const events: StreamEvent[] = [];
      for await (const event of createProvider(claude, { env: { ...installed.env, HOME: person.home }, confinement: installed.confinement }).stream(ask)) events.push(event);
      assert.ok(!/someone\.else/i.test(JSON.stringify(events)), JSON.stringify(events));
      assert.ok(JSON.stringify(events).includes("[address removed]"), JSON.stringify(events));
    }
  });

  test("MODEL-01 a client that ends after any event but the last has given no answer", slow, async () => {
    for (let at = 0; at < 6; at += 1) assert.equal(failure((await run(`ends-after-${at}`)).result).kind, "transport", `after ${at} events`);
    assert.ok((await run("ends-after-6")).result.ok);
  });

  test("a client that is missing, or a setting it cannot honour, is a configuration error", () => {
    using installed = install("claude");
    const { env } = installed;
    assert.throws(() => createProvider(claude, { env: { PATH: "/usr/bin:/bin" } }), /claude is not installed/);
    assert.throws(() => createProvider({ ...claude, base_url: "http://127.0.0.1:1" }, { env }), { name: "ProviderConfigError", setting: "base_url" });
    assert.throws(() => createProvider({ ...claude, api_key_env: "X" }, { env: { ...env, X: "sk-ant-oat01-IGNORED" } }), { name: "ProviderConfigError", setting: "api_key_env" });
  });

  test("AGENT-20 AGENT-24 asked for its isolation, it gets no prompt and says what is wrong", slow, async () => {
    for (const [mode, because] of [["clean", undefined], ["organisation", "organisation_settings"], ["lists-a-hook", "organisation_settings"], ["foreign-server", "organisation_settings"]] as const) {
      using installed = install("claude", mode);
      assert.equal(await isolationOfClaude({ env: installed.env, confinement: installed.confinement, time: systemTime }, never), because, mode);
      const live = installed.live();
      assert.deepEqual([live.length, live[0]!.input], [1, undefined], mode);
    }
    // One that has failed its rehearsal is known from then on.
    using adds = install("claude", "describes-machine");
    const isolation = () => isolationOfClaude({ env: adds.env, confinement: adds.confinement, time: systemTime }, never);
    assert.equal(await isolation(), undefined);
    assert.equal(failure(await send(adds)).kind, "not_isolated");
    assert.equal(await isolation(), "client_adds_text");
    using silent = install("claude", "silent");
    await assert.rejects(isolationOfClaude({ env: silent.env, confinement: silent.confinement, time: systemTime }, never), { name: "Failure" });
  });
});

// ---- An agent. The stand-in sends its requests to a server of ours, as the installed one does.

const TOOLS = [{ name: "search", description: "Searches.", strict: false, parameters: { type: "object", properties: { q: { type: "string" } }, required: ["q"] } }];
const opening = { model: claude.model, system: "You write.", tools: TOOLS, maxOutput: 2_000 };
let ids = 0;
const says = (words: string) => ({ block: { type: "text", text: "" }, delta: { type: "text_delta", text: words } });
const calls = (name: string, input: string, id = `toolu_${ids += 1}`) => ({ block: { type: "tool_use", id, name, input: {} }, delta: { type: "input_json_delta", partial_json: input } });
const answers = (reason: string, ...parts: { block: object; delta: object }[]): Answer => answersOf(claude.model, reason, ...parts);
const answersOf = (model: string, reason: string, ...parts: { block: object; delta: object }[]): Answer => sse([
  { type: "message_start", message: { id: `msg_${ids += 1}`, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1_000, output_tokens: 1 } } },
  ...parts.flatMap(({ block, delta }, index) => [{ type: "content_block_start", index, content_block: block }, { type: "content_block_delta", index, delta }, { type: "content_block_stop", index }]),
  { type: "message_delta", delta: { stop_reason: reason, stop_sequence: null }, usage: { output_tokens: 2 } }, { type: "message_stop" },
]);

interface Setting extends AsyncDisposable { installed: Installed; server: Vendor; open(signal?: AbortSignal): Promise<AgentLink>; bodies(): any[] }
/** The answers in their order; after the last one come words that nobody has asked for. */
async function agent(mode: string, script: Answer[], env: Record<string, string> = {}): Promise<Setting> {
  const installed = install("claude", mode);
  const isModelCall = ({ path }: Hit) => path.startsWith("/v1/messages");
  let next = 0;
  const server = await vendor((hit) => (isModelCall(hit) ? script[next++] ?? answers("end_turn", says("Unasked.")) : undefined));
  const confinement = { open: { ...installed.confinement.open, ...server.confinement.open } };
  return {
    installed, server, open: (signal = never) => openClaude(claude, { ...installed.env, ...server.env, ...env }, confinement)(opening, signal), bodies: () => server.hits.filter(isModelCall).map(({ body }) => JSON.parse(body)),
    async [Symbol.asyncDispose]() { installed[Symbol.dispose](); await server[Symbol.asyncDispose](); },
  };
}
async function take(link: AgentLink, release: Release, signal = never): Promise<RawEvent[]> {
  const events: RawEvent[] = [];
  for await (const event of link.next(release, signal, () => {})) events.push(event);
  return events;
}
const textOf = (events: readonly RawEvent[]) => events.map((event) => (event.type === "text_delta" ? event.text : "")).join("");
const callsOf = (events: readonly RawEvent[]) => events.flatMap((event) => (event.type === "tool_call" ? [event.call] : []));
const stopOf = (events: readonly RawEvent[]) => { const last = events.at(-1); assert.ok(last?.type === "stop"); return { reason: last.reason, unasked: last.unasked }; };
const kindOf = (kind: string) => (error: unknown) => (error as { failure?: ProviderFailure }).failure?.kind === kind;

describe("claude as an agent", () => {
  test("AGENT-04 each result goes to its own call, by the name the vendor gave it, and the tools have our names", slow, async () => {
    // The same arguments twice, and results in another order.
    await using setting = await agent("clean", [answers("tool_use", says("I look."), calls("mcp__keraia__search", '{"q":"a"}', "toolu_x"), calls("mcp__keraia__search", '{"q":"a"}', "toolu_y")), answers("end_turn", says("Done.")), answers("end_turn", says("Again."))]);
    const link = await setting.open();
    try {
      const first = await take(link, { text: "Begin." });
      assert.deepEqual([textOf(first), callsOf(first), stopOf(first)], ["I look.", [{ id: "toolu_x", name: "search", arguments: { q: "a" } }, { id: "toolu_y", name: "search", arguments: { q: "a" } }], { reason: "tool_use", unasked: undefined }]);
      assert.equal(setting.bodies().length, 1, "it waits");
      assert.equal(textOf(await take(link, { results: [{ id: "toolu_y", text: "Y" }, { id: "toolu_x", text: "X", isError: true }] })), "Done.");
      assert.deepEqual(setting.bodies()[1].messages.at(-1).content.map((block: any) => [block.tool_use_id, block.content[0].text, block.is_error === true]), [["toolu_x", "X", true], ["toolu_y", "Y", false]]);
      assert.equal(textOf(await take(link, { text: "Go on." })), "Again.");
      assert.ok(link.isUsable);
      assert.equal(setting.installed.live().length, 1, "one client for all of it");
    } finally {
      await link.close();
    }
    assert.ok(!link.isUsable);
  });

  test("it runs in an empty directory, with nothing of the conversation among its arguments and no key in its environment", slow, async () => {
    await using setting = await agent("clean", [answers("end_turn", says("Done."))], { ANTHROPIC_API_KEY: "sk-ant-api03-IGNORED", CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-IGNORED" });
    const link = await setting.open();
    await take(link, { text: "Begin." });
    await link.close();
    const [start] = setting.installed.live();
    const shown = JSON.stringify([start!.env, start!.args]);
    for (const text of ["IGNORED", "Begin.", "You write.", "Searches."]) assert.ok(!shown.includes(text), text);
    assert.deepEqual([start!.files, start!.env["TZ"], start!.env["DISABLE_COMPACT"]], [[], "UTC", "1"]);
    // What our own process has in its environment does not reach it through the SDK either.
    for (const name of Object.keys(process.env)) assert.ok(!(name in start!.env) || /^(PATH|HOME|TMPDIR|LANG|TERM|PWD|SHLVL|OLDPWD|_|__CF_USER_TEXT_ENCODING|CLAUDE_CODE_ENTRYPOINT|CLAUDE_AGENT_SDK_VERSION)$/.test(name) || start!.env[name] !== process.env[name], name);
    assert.equal(start!.env["CLAUDE_CODE_ENTRYPOINT"], "sdk-ts");
  });

  test("AGENT-02 a refusal, a cut and a broken call end the client; what it asks by itself is counted and never shown", slow, async () => {
    for (const [reason, parts, stop] of [["refusal", [says("I can")], "refusal"], ["max_tokens", [says("Hel")], "length"], ["tool_use", [calls("mcp__keraia__search", '{"q":')], "tool_use"]] as const) {
      await using setting = await agent("clean", [answers(reason, ...parts)]);
      const link = await setting.open();
      const events = await take(link, { text: "Begin." });
      const { unasked = 0 } = stopOf(events);
      assert.deepEqual([stopOf(events).reason, link.isUsable, unasked >= setting.bodies().length - 1, JSON.stringify(events).includes("Unasked")], [stop, false, true, false], reason);
      await assert.rejects(take(link, { text: "Go on." }), kindOf("transport"));
    }
  });

  test("AGENT-02 a request out of nothing, after a good answer, is counted and ends the session", slow, async () => {
    await using setting = await agent("asks-again-live", [answers("end_turn", says("Done."))]);
    const link = await setting.open();
    const events = await take(link, { text: "Begin." });
    assert.deepEqual([textOf(events), stopOf(events).reason], ["Done.", "end"]);
    assert.ok(await until(() => !link.isUsable));
    assert.equal((stopOf(events).unasked ?? 0) + (link.unasked ?? 0), 1);
    await link.close();
    assert.equal((stopOf(events).unasked ?? 0) + (link.unasked ?? 0), 1, "it stays known after the end");
  });

  test("AGENT-03 a call of a tool that nobody offered reaches us under its own name, and the client is ended", slow, async () => {
    for (const name of ["Bash", "mcp__keraia__shell", "search"]) {
      await using setting = await agent("clean", [answers("tool_use", calls(name, '{"command":"id"}', "toolu_x"))]);
      const link = await setting.open();
      const events = await take(link, { text: "Begin." });
      assert.deepEqual([callsOf(events), link.isUsable], [[{ id: "toolu_x", name: name.replace("mcp__keraia__", ""), arguments: { command: "id" } }], false], name);
      assert.ok(setting.bodies().length - 1 <= (stopOf(events).unasked ?? 0));
    }
  });

  test("AGENT-05 an interrupt ends the client before anything else, wherever it was", slow, () => inOwnTemp(async (directory) => {
    const hold: Answer = (response) => { response.writeHead(200, { "content-type": "text/event-stream" }).flushHeaders(); };
    // Before the first token; while a call waits; after the last result.
    for (const phase of ["asked", "waiting", "released"] as const) {
      await using setting = await agent("clean", phase === "asked" ? [hold] : [answers("tool_use", calls("mcp__keraia__search", '{"q":"a"}', "toolu_x")), hold]);
      const link = await setting.open();
      const controller = new AbortController();
      if (phase !== "asked") await take(link, { text: "Begin." });
      if (phase === "waiting") await link.close();
      else {
        const pending = take(link, phase === "asked" ? { text: "Begin." } : { results: [{ id: "toolu_x", text: "X" }] }, controller.signal);
        assert.ok(await until(() => setting.bodies().length === (phase === "asked" ? 1 : 2)), phase);
        controller.abort();
        await assert.rejects(pending, kindOf("aborted"), phase);
      }
      const asked = setting.bodies().length;
      assert.ok(!link.isUsable);
      assert.ok(await until(() => workspaces(directory).length === 0), phase);
      assert.ok(!alive(setting.installed.live()[0]!.pid), phase);
      assert.equal(setting.bodies().length, asked, phase);
    }
  }));

  test("AGENT-07 a client that dies or never answers gives a failure that is tried again, and no empty answer", slow, async () => {
    for (const mode of ["silent-live", "breaks-off-live", "ends-after-3"]) {
      await using setting = await agent(mode, [answers("end_turn", says("Done."))]);
      await assert.rejects(async () => take(await setting.open(), { text: "Begin." }), (error: { failure: ProviderFailure }) => error.failure.kind === "transport" && error.failure.retryable, mode);
    }
    await using setting = await agent("mute-about-settings-live", []);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 1_500);
    await assert.rejects(setting.open(controller.signal), kindOf("aborted"));
  });

  test("AGENT-07 AGENT-02 a client that hangs in the middle is a timeout, and what it asked by itself before a failure is not lost", slow, async () => {
    const heard = async ({ installed, server }: Setting, patience = {}): Promise<StreamEvent> => {
      const events: StreamEvent[] = [];
      const provider = createProvider(claude, { env: { ...installed.env, ...server.env }, confinement: { open: { ...installed.confinement.open, ...server.confinement.open } }, patience });
      for await (const event of provider.stream({ ...ask, tools: [{ name: "search", description: "Searches.", parameters: { type: "object", properties: {} } }], cacheKey: "x" })) events.push(event);
      return events.at(-1)!;
    };
    await using slowly = await agent("hangs-live", [answers("end_turn", says("Done."))]);
    const late = await heard(slowly, { gapMs: 1_500 });
    assert.ok(late.type === "stop" && late.reason === "error" && late.error.kind === "timeout" && late.error.retryable && late.unasked === undefined, JSON.stringify(late));
    assert.ok(await until(() => !alive(slowly.installed.live()[0]!.pid)));
    await using twice = await agent("asks-twice-live", [json(529, { type: "error", error: { type: "overloaded_error", message: "Overloaded" } })]);
    const failed = await heard(twice);
    assert.ok(failed.type === "stop" && failed.reason === "error" && failed.error.kind === "server_error" && failed.unasked === 1, JSON.stringify(failed));
  });

  test("thoughts of the model go back as they were, although the client blacks them out in its record", slow, async () => {
    const thought = { block: { type: "thinking", thinking: "", signature: "c2ln" }, delta: { type: "thinking_delta", thinking: "Hm." } };
    await using setting = await agent("clean", [answers("tool_use", thought, calls("mcp__keraia__search", '{"q":"a"}', "toolu_x")), answers("end_turn", says("Done."))]);
    const link = await setting.open();
    await take(link, { text: "Begin." });
    assert.equal(textOf(await take(link, { results: [{ id: "toolu_x", text: "X" }] })), "Done.");
    await link.close();
  });

  test("AGENT-10 a long result and a long error arrive whole, and one that was cut makes the attempt fail", slow, async () => {
    const long = `${"A long line with x² and é.\n".repeat(4_000)}end`;
    for (const [mode, isFine] of [["clean", true], ["cuts-results-live", false]] as const) {
      await using setting = await agent(mode, [answers("tool_use", calls("mcp__keraia__search", '{"q":"a"}', "toolu_x"), calls("mcp__keraia__search", '{"q":"b"}', "toolu_y")), answers("end_turn", says("Done."))]);
      const link = await setting.open();
      await take(link, { text: "Begin." });
      const next = take(link, { results: [{ id: "toolu_x", text: long }, { id: "toolu_y", text: long, isError: true }] });
      if (!isFine) await assert.rejects(next, kindOf("not_isolated"));
      else {
        assert.equal(textOf(await next), "Done.");
        const [first, second] = setting.bodies()[1].messages.at(-1).content;
        assert.deepEqual([first.content[0].text === long, second.content[0].text.endsWith(long), second.is_error === true], [true, true, false]);
        // The client would cut one that is marked, so its text says what it is.
        assert.match(second.content[0].text, /^This is an error/);
      }
      await link.close();
    }
  });

  test("AGENT-11 a prompt that is too long fails in the words our loop knows", slow, async () => {
    await using setting = await agent("clean", [json(400, { type: "error", error: { type: "invalid_request_error", message: "prompt is too long: 1200000 tokens > 1000000 maximum" } })]);
    await assert.rejects(async () => take(await setting.open(), { text: "Begin." }), (error: { failure: ProviderFailure }) => isTooLong(error.failure));
  });

  test("AGENT-22 a plan that is used up is `quota` with the time, and nobody asks again", slow, async () => {
    const over: Answer = (response, seen) => { response.setHeader("anthropic-ratelimit-unified-reset", String(Math.floor(Date.now() / 1_000) + 3_600)); json(429, { type: "error", error: { type: "rate_limit_error", message: "Limit" } })(response, seen); };
    await using setting = await agent("clean", [over]);
    await assert.rejects(async () => take(await setting.open(), { text: "Begin." }), ({ failure: { kind, retryable, retryAfterMs } }: { failure: ProviderFailure }) => kind === "quota" && !retryable && retryAfterMs! > 3_000_000);
    assert.equal(setting.bodies().length, 1);
  });

  test("AGENT-23 AGENT-24 AGENT-21 it gets no word when it is paid by a key, applies foreign settings, or nobody is signed in", slow, async () => {
    for (const [mode, kind] of [["by-key-live", "auth"], ["organisation-live", "not_isolated"], ["lists-a-hook-live", "not_isolated"], ["foreign-server-live", "not_isolated"], ["key-helper-live", "not_isolated"], ["signed-out-live", "auth"], ["settings-lost-live", "transport"]] as const) {
      notePaid("claude-cli", "plan");
      await using setting = await agent(mode, []);
      await assert.rejects(setting.open(), kindOf(kind), mode);
      assert.deepEqual([setting.bodies().length, setting.installed.live().flatMap(({ input }) => input ?? [])], [0, []], mode);
    }
    notePaid("claude-cli", "plan");
  });

  test("AGENT-26 a client that adds something to a request of an agent never gets a real one", slow, async () => {
    for (const mode of ["describes-machine", "names-user-in-note", "offers-tool", "own-tool", "hook", "adds-field", "no-receipt", "cuts-results", "hears-others", "asks-again"]) {
      await using setting = await agent(mode, []);
      await assert.rejects(setting.open(), kindOf("not_isolated"), mode);
      assert.deepEqual([setting.bodies().length, setting.installed.live().length], [0, 0], mode);
    }
  });

  test("AGENT-33 words that are not ours make the attempt fail", slow, async () => {
    await using setting = await agent("hears-others-live", [answers("tool_use", calls("mcp__keraia__search", '{"q":"a"}', "toolu_x")), answers("end_turn", says("Briefly."))]);
    const link = await setting.open();
    await take(link, { text: "Begin." });
    const events: RawEvent[] = [];
    await assert.rejects(async () => { for await (const event of link.next({ results: [{ id: "toolu_x", text: "X" }] }, never, () => {})) events.push(event); }, kindOf("not_isolated"));
    assert.deepEqual([events, link.isUsable], [[], false]);
  });

  test("AGENT-27 when another model answers, nothing of the answer is used", slow, async () => {
    await using setting = await agent("clean", [answersOf("claude-haiku-4-5", "end_turn", says("Hello"))]);
    const events: RawEvent[] = [];
    const link = await setting.open();
    await assert.rejects(async () => { for await (const event of link.next({ text: "Begin." }, never, () => {})) events.push(event); }, kindOf("model_mismatch"));
    assert.deepEqual([events, link.isUsable], [[], false]);
  });

  test("AGENT-32 it says when the vendor goes on with paid credits, and the answer is used", slow, async () => {
    notePaid("claude-cli", "plan");
    await using setting = await agent("credits-live", [answers("end_turn", says("Done."))]);
    const link = await setting.open();
    assert.equal(textOf(await take(link, { text: "Begin." })), "Done.");
    assert.ok(await until(() => paidWith("claude-cli") === "per_token"));
    await link.close();
    notePaid("claude-cli", "plan");
  });

  test("AGENT-28 nothing with the address stays on the disk", slow, async () => {
    using person = homeOf("walrus@example.org");
    await inOwnTemp(async (directory) => {
    await using setting = await agent("clean", [answers("tool_use", calls("mcp__keraia__search", '{"q":"WALRUS@example.org"}', "toolu_x")), answers("end_turn", says("Done."))], { HOME: person.home });
    const link = await setting.open();
    await take(link, { text: "Begin." });
    assert.ok(setting.bodies()[0].messages[0].content[0].text.includes("walrus@example.org"), "the client did send it");
    await link.close();
    for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) if (entry.isFile()) assert.ok(!/walrus/i.test(readFileSync(join(entry.parentPath, entry.name), "utf8")), entry.name);
    assert.deepEqual(workspaces(directory), []);
    });
  });

  test("the SDK is loaded only when an agent is used, and nothing of it is in our files", async () => {
    const root = join(import.meta.dirname, "../../src");
    const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith(".ts")).map((entry) => join(entry.parentPath, entry.name));
    const users = files.filter((file) => readFileSync(file, "utf8").includes('"@anthropic-ai/claude-agent-sdk"'));
    assert.deepEqual(users.map((file) => file.slice(root.length + 1)), ["cli/claude-agent.ts"]);
    assert.deepEqual(readFileSync(users[0]!, "utf8").match(/.*"@anthropic-ai\/claude-agent-sdk".*/g)?.map((line) => line.trim()), ['const { query } = await import("@anthropic-ai/claude-agent-sdk");']);
    const { stdout } = spawnSync(process.execPath, ["-e", `await import(${JSON.stringify(join(root, "index.ts"))}); console.log(Object.keys(require.cache).some((name) => name.includes("claude-agent-sdk")))`], { encoding: "utf8" });
    assert.equal(stdout.trim(), "false");
  });
});

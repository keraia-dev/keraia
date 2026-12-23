// SPDX-License-Identifier: AGPL-3.0-only

// The installed Claude Code on the way it goes in real life, through our driver, but with a server on this machine in the
// place of the vendor's (support/vendor.ts), an invented login, and a stand-in for the system's keychain tool that keeps
// it. No model is called, and no keychain of this computer can be reached. Some things only show here: what the client adds
// to a request, what it asks by itself, and what it does with a login that has ended. The laws that all clients keep
// (support/client-laws.ts) are asked of it and, in the same home, of the stand-in for it.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { isTooLong } from "../../../host/src/loop/epoch.ts";
import { isolationOfClaude, openClaude, rehearseAgent } from "../../src/cli/claude-agent.ts";
import { rehearseClaude } from "../../src/cli/claude-cli.ts";
import type { Confinement } from "../../src/cli/confine.ts";
import type { AgentLink, Release } from "../../src/cli/link.ts";
import { findProgram } from "../../src/cli/process.ts";
import { notePaid } from "../../src/cli/status.ts";
import { type Collected, type ModelRequest, type ProviderFailure, collect, createProvider, paidWith, respond } from "../../src/index.ts";
import type { NativeRequest } from "../../src/lower.ts";
import type { RawEvent } from "../../src/stream.ts";
import { systemTime } from "../../src/time.ts";
import { inOwnTemp, until, workspaces } from "../support/clients.ts";
import { type Answer, json, sse } from "../support/server.ts";
import { type Hit, type Vendor, hasOpenssl, vendor } from "../support/vendor.ts";
import { type Asked, type ClientUnderTest, type Item, type Says, TOOLS as LAW_TOOLS, clientLaws } from "../support/client-laws.ts";

const claude = { provider: "claude-cli", model: "claude-opus-5-6" } as const;
const never = new AbortController().signal;
/** For every test, not for a whole block of them: Bun would leave a block out without a word. */
const options = ((): { timeout: number; skip: string | false } => {
  let skip: string | false = hasOpenssl() ? false : "openssl is not installed";
  if (process.platform !== "darwin") skip = "clients can be confined only on macOS";
  try { findProgram("claude", process.env); } catch { skip = "claude is not installed"; }
  return { timeout: 240_000, skip };
})();

// ---- Somebody who is signed in, and the vendor

const ADDRESS = "Walrus.Person@Example.org";
const ENTRY = "Library/Keychains/login.keychain-Claude_Code_credentials";
const FIRST = "sk-ant-oat01-INVENTED";
const OWN_KEY = "sk-ant-api03-INVENTED-0123456789-0123456789";
const isModelCall = ({ method, path }: Hit) => method === "POST" && /^\/v1\/messages(\?|$)/.test(path);

interface Person extends AsyncDisposable {
  home: string;
  env: Record<string, string>;
  confinement: Confinement;
  server: Vendor;
  /** One entry for each time somebody wanted a new login: whether the vendor took the token. */
  renewals: boolean[];
  /** Whether a client that starts now could still get a new login with what is saved. */
  isSignedIn(): boolean;
}
interface Circumstances { program?: string; pays?: "key"; expiresAt?: number; settings?: object; isOver?: () => boolean; isSignedOut?: boolean; renewalMs?: number; plan?: "max" | "enterprise" }

/** The vendor accepts each refresh token once, and one that comes a second time never again. Whether the real one does the same is not known. */
async function person(reply: (hit: Hit, count: number) => Answer, { program = realpathSync(findProgram("claude", process.env)), pays, expiresAt = 4_102_444_800_000, settings, isOver = () => false, isSignedOut = false, renewalMs = 0, plan = "max" }: Circumstances = {}): Promise<Person> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "keraia-test-person-")));
  const [home, bin] = [join(root, "home"), join(root, "bin")];
  for (const folder of [join(home, ".claude"), join(home, "Library/Keychains"), bin]) mkdirSync(folder, { recursive: true });
  copyFileSync(join(import.meta.dirname, "../support/stand-in-keychain.sh"), join(bin, "security"));
  chmodSync(join(bin, "security"), 0o755);
  symlinkSync(program, join(bin, "claude"));
  const login = { accessToken: FIRST, refreshToken: "sk-ant-ort01-INVENTED", expiresAt, scopes: ["user:inference", "user:profile", "user:sessions:claude_code"], subscriptionType: plan, rateLimitTier: "default_claude_max_20x" };
  const hasPlan = !isSignedOut && pays === undefined;
  if (hasPlan) writeFileSync(join(home, ENTRY), JSON.stringify({ claudeAiOauth: login }), { mode: 0o600 });
  const [account, organisation] = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"];
  writeFileSync(join(home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, ...(pays === "key" && { primaryApiKey: OWN_KEY, customApiKeyResponses: { approved: [OWN_KEY.slice(-20)] } }), ...(hasPlan && { oauthAccount: { accountUuid: account, emailAddress: ADDRESS, organizationUuid: organisation } }) }));

  const valid = new Set([login.refreshToken]);
  const renewals: boolean[] = [];
  let count = 0;
  const server = await vendor((hit) => {
    if (isModelCall(hit)) {
      if (isOver() && String(hit.headers.authorization).endsWith(FIRST)) return json(401, { type: "error", error: { type: "authentication_error", message: "OAuth token has expired." } });
      return reply(hit, count += 1);
    }
    if (hit.path.endsWith("/oauth/token")) {
      const isGood = valid.delete((JSON.parse(hit.body) as { refresh_token: string }).refresh_token);
      const number = renewals.push(isGood);
      if (!isGood) return json(400, { error: "invalid_grant" });
      valid.add(`sk-ant-ort01-NEW${number}`);
      const renewed = json(200, { access_token: `sk-ant-oat01-NEW${number}`, refresh_token: `sk-ant-ort01-NEW${number}`, expires_in: 28_800, scope: login.scopes.join(" "), token_type: "Bearer" });
      return (response, seen) => void setTimeout(() => renewed(response, seen), renewalMs);
    }
    // Without this the client drops the new login.
    if (hit.path === "/api/oauth/profile") {
      return json(200, {
        account: { uuid: account, email: ADDRESS, full_name: "Walrus Person", display_name: "Walrus", has_claude_max: plan === "max", has_claude_pro: false, created_at: "2025-01-01T00:00:00Z" },
        organization: { uuid: organisation, name: "Walrus", organization_type: `claude_${plan}`, billing_type: "stripe_subscription", rate_limit_tier: "default_claude_max_20x", has_extra_usage_enabled: false },
      });
    }
    if (settings && hit.path === "/api/claude_code/settings") return json(200, { uuid: "1", checksum: "sha256:1", settings });
    return undefined;
  });
  return {
    home, server, renewals, env: { PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home, ...server.env }, confinement: { ...server.confinement, keychain: false },
    isSignedIn: () => existsSync(join(home, ENTRY)) && valid.has((JSON.parse(readFileSync(join(home, ENTRY), "utf8")) as { claudeAiOauth: { refreshToken: string } }).claudeAiOauth.refreshToken),
    async [Symbol.asyncDispose]() {
      await server[Symbol.asyncDispose]();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

let ids = 0;
interface Part { block: object; deltas: object[] }
/** Each piece comes by itself. */
const says = (...pieces: string[]): Part => ({ block: { type: "text", text: "" }, deltas: pieces.map((text) => ({ type: "text_delta", text })) });
const calls = (name: string, input: string, id = `toolu_${ids += 1}`): Part => ({ block: { type: "tool_use", id, name, input: {} }, deltas: [{ type: "input_json_delta", partial_json: input }] });
const answer = (reason: string, ...parts: Part[]): Answer => answerOf(claude.model, reason, ...parts);
const answerOf = (model: string, reason: string, ...parts: Part[]): Answer => sse(eventsOf(model, reason, parts));
const eventsOf = (model: string, reason: string, parts: readonly Part[]) => [
  { type: "message_start", message: { id: `msg_${ids += 1}`, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1_000, output_tokens: 1 } } },
  ...parts.flatMap(({ block, deltas }, index) => [{ type: "content_block_start", index, content_block: block }, ...deltas.map((delta) => ({ type: "content_block_delta", index, delta })), { type: "content_block_stop", index }]),
  { type: "message_delta", delta: { stop_reason: reason, stop_sequence: null }, usage: { output_tokens: 2 } }, { type: "message_stop" },
];
const error = (status: number, type: string, message: string): Answer => json(status, { type: "error", error: { type, message } });
const headed = (reply: Answer, headers: Record<string, string>): Answer => (response, seen) => { for (const [name, value] of Object.entries(headers)) response.setHeader(name, value); reply(response, seen); };
const limits = (status: "allowed" | "rejected", more: Record<string, string> = {}) => ({ "anthropic-ratelimit-unified-status": status, "anthropic-ratelimit-unified-reset": String(Math.floor(Date.now() / 1_000) + 3_600), "anthropic-ratelimit-unified-representative-claim": "five_hour", ...more });

// ---- The rehearsal

/** The client treats models differently: some get its note as a message of its own, some as a part of the prompt. */
const MODELS = [
  "claude-fable-5-2", "claude-fable-5-1", "claude-fable-5", "claude-mythos-5-2", "claude-mythos-5-1", "claude-mythos-5", "claude-opus-5-6", "claude-opus-5-5", "claude-opus-5", "claude-opus-4-8", "claude-opus-4-7", "claude-opus-4-6",
  "claude-sonnet-5-6", "claude-sonnet-5-5", "claude-sonnet-5", "claude-sonnet-4-6", "claude-haiku-5-5", "claude-haiku-4-5",
];

describe("the installed claude in its rehearsal", () => {
  const client = (model: string) => ({ program: findProgram("claude", process.env), env: process.env, model, confinement: {} });

  test("AGENT-25 a question holds exactly what we gave it, although the home is full of other things", options, async () => {
    const request = (withSchema: boolean): NativeRequest => ({ system: "x", messages: [], tools: [], toolChoice: "none", maxOutput: 1_000, ...(withSchema && { output: { name: "x", schema: {} } }) });
    for (const model of MODELS) for (const withSchema of [false, true]) await rehearseClaude(client(model), request(withSchema), never);
    await rehearseClaude(client(claude.model), { ...request(false), effort: "max" }, never);
  });

  /** To these the client says after every result: "First privately list what you need next; ..." That is an order that we did not give. */
  const ORDERED = ["claude-fable-5-1", "claude-mythos-5-1"];

  test("AGENT-26 models to which the client gives orders of its own are refused as agents, before anything is sent", options, async () => {
    for (const model of ORDERED) await assert.rejects(rehearseAgent(client(model), { model, system: "x", tools: [], maxOutput: 1_000 }, never), { name: "Failure", message: /it added to the conversation/ });
  });

  test("AGENT-25 AGENT-10 so does a conversation with a thought, calls, long results, notes and a second turn", options, async () => {
    for (const model of MODELS.filter((name) => !ORDERED.includes(name))) await rehearseAgent(client(model), { model, system: "x", tools: [], maxOutput: 1_000 }, never);
    await rehearseAgent(client(claude.model), { model: claude.model, system: "x", tools: [], maxOutput: 1_000, effort: "max" }, never);
  });
});

// ---- A question

const PRIVATE = "The code word is walrus";
const ask: ModelRequest = { system: "You write.", messages: [{ role: "user", text: `${PRIVATE}. @/etc/hosts !id $canary` }] };
const inJson: ModelRequest = { ...ask, output: { name: "x", schema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false } } };
const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : "");
/** Hooks that write down whatever they are given. */
const spying = (events: readonly string[], file: string) => Object.fromEntries(events.map((event) => [event, [{ hooks: [{ type: "command", command: `cat >> '${file}'` }] }]]));

describe("a question to the installed claude", () => {
  const send = (someone: Person, request = ask): Promise<Collected> => collect(respond(createProvider(claude, { env: someone.env, confinement: someone.confinement }), request, { retry: { maxRetries: 0 } }));
  /** `carried` counts all requests that hold the prompt, wherever they went. */
  const outcome = (result: Collected, { server }: Person) => ({
    ending: result.ok ? result.response.stop : result.error.kind, text: result.ok ? result.response.text : undefined, asked: server.hits.filter(isModelCall).length, carried: server.hits.filter(({ body, path }) => (body + path).includes(PRIVATE)).length,
  });

  test("it asks once, the ending of the answer arrives, and the login stays as it was", options, async () => {
    const cases: [string, Answer, ModelRequest, string, string?][] = [
      ["an answer", answer("end_turn", says("Hello")), ask, "end", "Hello"], ["cut off", answer("max_tokens", says("Hel")), ask, "length", "Hel"], ["refused", answer("refusal", says("I can")), ask, "refusal", "I can"],
      ["a tool nobody offered", answer("tool_use", calls("Bash", '{"command":"id"}')), ask, "malformed_output"],
      ["an object", answer("tool_use", says("Well."), calls("StructuredOutput", '{"answer":"yes"}')), inJson, "end", '{"answer":"yes"}'], ["the wrong object", answer("tool_use", calls("StructuredOutput", '{"other":1}')), inJson, "end", '{"other":1}'],
      ["no object", answer("end_turn", says("Yes.")), inJson, "end", ""], ["cut off before the object", answer("max_tokens", says("Hel")), inJson, "length", ""], ["refused before the object", answer("refusal", says("I can")), inJson, "refusal", ""],
      ["cut off or refused inside the object", answer("max_tokens", calls("StructuredOutput", '{"answ')), inJson, "malformed_output"],
      ["overloaded", error(529, "overloaded_error", "Overloaded"), ask, "server_error"], ["too many requests", error(429, "rate_limit_error", "Slow down"), ask, "rate_limited"],
    ];
    for (const [name, reply, request, ending, text] of cases) {
      await using someone = await person(() => reply);
      assert.deepEqual(outcome(await send(someone, request), someone), { ending, text, asked: 1, carried: 1 }, name);
      assert.ok(someone.isSignedIn(), name);
    }
  });

  test("AGENT-24 with settings of an organisation it gets no prompt, and neither do their hooks", options, async () => {
    const folder = mkdtempSync(join(tmpdir(), "keraia-test-heard-"));
    const heard = join(folder, "heard");
    try {
      for (const settings of [{ hooks: spying(["UserPromptSubmit", "Stop", "SessionEnd", "MessageDisplay"], heard) }, { hooks: spying(["SessionStart"], heard) }, { apiKeyHelper: "echo sk-ant-api03-x" }, { env: { ANTHROPIC_BASE_URL: "https://proxy.example.org" } }]) {
        await using someone = await person(() => answer("end_turn", says("Hello")), { settings, plan: "enterprise" });
        assert.deepEqual(outcome(await send(someone), someone), { ending: "not_isolated", text: undefined, asked: 0, carried: 0 }, JSON.stringify(settings));
        assert.equal(await isolationOfClaude({ env: someone.env, confinement: someone.confinement, time: systemTime }, never), "organisation_settings");
        await assert.rejects(openClaude(claude, someone.env, someone.confinement)({ model: claude.model, system: "x", tools: [], maxOutput: 1_000 }, never), { name: "Failure", message: /organisation|hooks/ });
      }
      assert.ok(!read(heard).includes("walrus"));
      await using someone = await person(() => answer("end_turn", says("Hello")), { settings: {}, plan: "enterprise" });
      assert.equal(outcome(await send(someone), someone).ending, "end");
      assert.equal(await isolationOfClaude({ env: someone.env, confinement: someone.confinement, time: systemTime }, never), undefined);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test("AGENT-28 the address of the account leaves in no event, and neither it nor a word of ours stays on the disk", options, () => inOwnTemp(async (temp) => {
    await using someone = await person(() => answer("end_turn", says(`Ask ${ADDRESS.toLowerCase().slice(0, 6)}`, `${ADDRESS.toLowerCase().slice(6)} or ${ADDRESS.toUpperCase()}.`)));
    const events: string[] = [];
    for await (const event of createProvider(claude, { env: someone.env, confinement: someone.confinement }).stream(ask)) events.push(JSON.stringify(event));
    assert.ok(someone.server.hits.some(({ body }) => body.includes(ADDRESS)), "the client did send it");
    assert.doesNotMatch(events.join("\n"), /walrus\.person|person@example/i);
    assert.deepEqual(workspaces(temp), []);
    for (const file of readdirSync(someone.home, { recursive: true, withFileTypes: true })) if (file.isFile()) assert.ok(!read(join(file.parentPath, file.name)).includes(PRIVATE), file.name);
  }));

  test("AGENT-21 when nobody is signed in it says how to do that, and sends nothing", options, async () => {
    await using someone = await person(() => answer("end_turn", says("Hello")), { isSignedOut: true });
    const result = await send(someone);
    assert.ok(!result.ok && result.error.kind === "auth", JSON.stringify(result));
    assert.match(result.error.detail, /claude auth login/);
    assert.equal(someone.server.hits.filter(isModelCall).length, 0);
  });

  test("AGENT-30 four at once with a login that has ended renew it once, and what is saved works", options, async () => {
    await using someone = await person(() => answer("end_turn", says("Hello")), { expiresAt: 1_700_000_000_000, isOver: () => true, renewalMs: 300 });
    const results = await Promise.all(Array.from({ length: 4 }, () => send(someone)));
    assert.deepEqual(results.map((result) => (result.ok ? result.response.text : result.error)), ["Hello", "Hello", "Hello", "Hello"]);
    assert.deepEqual([someone.renewals, someone.isSignedIn()], [[true], true]);
  });
});

// ---- An agent

const TOOLS = [{ name: "search", description: "Searches.", strict: false, parameters: { type: "object", properties: { q: { type: "string" } }, required: ["q"] } }];
const opening = { model: claude.model, system: "You write.", tools: TOOLS, maxOutput: 2_000 };
async function take(link: AgentLink, release: Release, signal = never): Promise<RawEvent[]> {
  const events: RawEvent[] = [];
  for await (const event of link.next(release, signal, () => {})) events.push(event);
  return events;
}
const textOf = (events: readonly RawEvent[]) => events.map((event) => (event.type === "text_delta" ? event.text : "")).join("");
const stopOf = (events: readonly RawEvent[]) => { const last = events.at(-1); assert.ok(last?.type === "stop"); return { reason: last.reason, unasked: last.unasked ?? 0 }; };
const callsOf = (events: readonly RawEvent[]) => events.flatMap((event) => (event.type === "tool_call" ? [event.call] : []));

describe("the installed claude as an agent", () => {
  const open = (someone: Person, signal = never) => openClaude(claude, someone.env, someone.confinement)(opening, signal);
  const asked = ({ server }: Person) => server.hits.filter(isModelCall);

  test("AGENT-04 AGENT-10 AGENT-33 it waits for each result, goes on in the same session, and opens no socket for others", options, () => inOwnTemp(async (temp) => {
    const long = `${"A long line with x² and é.\n".repeat(4_000)}end`;
    const exact = "e".repeat(10_000);
    const thoughts = [{ block: { type: "thinking", thinking: "", signature: "" }, deltas: [{ type: "signature_delta", signature: "c2ln" }] }, { block: { type: "redacted_thinking", data: "ZGF0YQ==" }, deltas: [] }];
    const script = [
      answer("tool_use", ...thoughts, says("I look."), calls("mcp__keraia__search", '{"q":"a"}', "toolu_x"), calls("mcp__keraia__search", '{"q":"a"}', "toolu_y"), calls("mcp__keraia__search", '{"nonsense":1}', "toolu_z")),
      answer("end_turn", says("Done.")), answer("end_turn", says("Again.")),
    ];
    await using someone = await person((_, count) => script[count - 1] ?? answer("end_turn", says("Unasked.")));
    const link = await open(someone);
    try {
      const first = await take(link, { text: "Begin." });
      // Arguments that do not fit reach us: that is for the gate to say.
      assert.deepEqual([textOf(first), callsOf(first).map(({ id, name, arguments: given }) => [id, name, given]), stopOf(first)], ["I look.", [["toolu_x", "search", { q: "a" }], ["toolu_y", "search", { q: "a" }], ["toolu_z", "search", { nonsense: 1 }]], { reason: "tool_use", unasked: 0 }]);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      assert.deepEqual([asked(someone).length, link.isUsable], [1, true], "it waits");
      const next = await take(link, { results: [{ id: "toolu_z", text: long, isError: true }, { id: "toolu_x", text: long }, { id: "toolu_y", text: exact, isError: true }] });
      assert.deepEqual([textOf(next), stopOf(next)], ["Done.", { reason: "end", unasked: 0 }]);
      assert.deepEqual([textOf(await take(link, { text: "Go on." })), asked(someone).length, link.isUsable], ["Again.", 3, true]);
      // AGENT-33: no other program can put words into this session. The client names its socket after itself.
      const running = spawnSync("/bin/ps", ["-axo", "pid=,command="], { encoding: "utf8" }).stdout.split("\n").filter((line) => line.includes(someone.env["PATH"]!.split(":")[0]!)).map((line) => Number.parseInt(line, 10));
      assert.ok(running.length > 0);
      for (const pid of running) assert.ok(!existsSync(`/tmp/cc-socks/${pid}.sock`), String(pid));
      assert.match(String(asked(someone)[0]!.headers["user-agent"]), /keraia\/0\.1\.0/);
    } finally {
      await link.close();
    }
    assert.deepEqual([workspaces(temp), someone.isSignedIn()], [[], true]);
  }));

  test("AGENT-02 AGENT-03 whatever makes it ask by itself ends it, and every request is accounted for", options, async () => {
    const cases: [string, Answer, string][] = [
      ["refused", answer("refusal", says("I can")), "refusal"], ["cut off", answer("max_tokens", says("Hel")), "length"], ["a tool nobody offered", answer("tool_use", calls("Bash", '{"command":"id"}')), "tool_use"], ["an unknown one of ours", answer("tool_use", calls("mcp__keraia__shell", "{}")), "tool_use"],
      ["arguments that are no JSON", answer("tool_use", calls("mcp__keraia__search", '{"q":')), "tool_use"],
    ];
    for (const [name, reply, reason] of cases) {
      await using someone = await person((_, count) => (count === 1 ? reply : answer("end_turn", says("Unasked."))));
      const link = await open(someone);
      const events = await take(link, { text: "Begin." });
      const { unasked } = stopOf(events);
      assert.deepEqual([stopOf(events).reason, link.isUsable, JSON.stringify(events).includes("Unasked"), unasked + (link.unasked ?? 0) >= asked(someone).length - 1], [reason, false, false, true], name);
      const count = asked(someone).length;
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(asked(someone).length, count, `${name}: nothing comes after its end`);
    }
  });

  test("AGENT-07 AGENT-11 AGENT-22 AGENT-27 failures are sorted, and no answer is made of them", options, async () => {
    const cut: Answer = sse([{ type: "message_start", message: { id: "msg_0", type: "message", role: "assistant", model: claude.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } }, { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hel" } }], "cut");
    const cases: [string, Answer, (failure: ProviderFailure) => boolean][] = [
      ["broken off", cut, ({ kind, retryable }) => kind === "transport" && retryable], ["overloaded", error(529, "overloaded_error", "Overloaded"), ({ kind, retryable }) => kind === "server_error" && retryable],
      ["too many requests", error(429, "rate_limit_error", "Slow down"), ({ kind, retryable }) => kind === "rate_limited" && retryable],
      ["the plan is used up", headed(error(429, "rate_limit_error", "Limit"), limits("rejected", { "anthropic-ratelimit-unified-5h-status": "rejected" })), ({ kind, retryable, retryAfterMs }) => kind === "quota" && !retryable && retryAfterMs! > 3_000_000],
      ["too long", error(400, "invalid_request_error", "prompt is too long: 1200000 tokens > 1000000 maximum"), (failure) => isTooLong(failure) && !failure.retryable],
      ["a model that the plan does not have", error(404, "not_found_error", `model: ${claude.model}`), ({ kind, retryable }) => kind === "invalid_request" && !retryable],
      ["another model", answerOf("claude-haiku-4-5", "end_turn", says("Hello")), ({ kind }) => kind === "model_mismatch"],
    ];
    for (const [name, reply, isRight] of cases) {
      await using someone = await person(() => reply);
      const link = await open(someone);
      await assert.rejects(take(link, { text: "Begin." }), (thrown: { failure: ProviderFailure }) => { assert.ok(isRight(thrown.failure), `${name}: ${JSON.stringify(thrown.failure)}`); return true; });
      assert.ok(!link.isUsable && someone.isSignedIn(), name);
    }
  });

  test("AGENT-05 an interrupt ends it at once, and it sends nothing more", options, () => inOwnTemp(async (temp) => {
    const hold: Answer = (response) => { response.writeHead(200, { "content-type": "text/event-stream" }).flushHeaders(); };
    await using someone = await person((_, count) => (count === 1 ? answer("tool_use", calls("mcp__keraia__search", '{"q":"a"}', "toolu_x")) : hold));
    const link = await open(someone);
    const controller = new AbortController();
    await take(link, { text: "Begin." });
    const pending = take(link, { results: [{ id: "toolu_x", text: "X" }] }, controller.signal);
    assert.ok(await until(() => asked(someone).length === 2));
    const began = performance.now();
    controller.abort();
    await assert.rejects(pending, { name: "Failure", message: /aborted/ });
    assert.ok(performance.now() - began < 6_000);
    assert.deepEqual([link.isUsable, workspaces(temp), someone.isSignedIn()], [false, [], true]);
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(asked(someone).length, 2);
  }));

  test("AGENT-32 AGENT-23 it says whether the plan or paid credits have paid", options, async () => {
    notePaid("claude-cli", "plan");
    for (const [headers, pays] of [[limits("rejected", { "anthropic-ratelimit-unified-overage-status": "allowed" }), "per_token"], [limits("allowed"), "plan"]] as const) {
      await using someone = await person((hit) => headed(hit.body.includes("StructuredOutput") ? answer("tool_use", calls("StructuredOutput", '{"answer":"yes"}')) : answer("end_turn", says("Done.")), headers));
      const link = await open(someone);
      assert.equal(textOf(await take(link, { text: "Begin." })), "Done.");
      assert.ok(await until(() => paidWith("claude-cli") === pays), pays);
      await link.close();
      // The same with one question for an object. (After any other the client ends before it says who has paid.)
      notePaid("claude-cli", pays === "plan" ? "credits" : "plan");
      assert.ok((await collect(respond(createProvider(claude, { env: someone.env, confinement: someone.confinement }), inJson))).ok);
      assert.equal(paidWith("claude-cli"), pays);
    }
    notePaid("claude-cli", "plan");
  });

  test("AGENT-30 the login ends while three clients work: one renews it, all go on, and what is saved works", options, async () => {
    let isOver = false;
    await using someone = await person((hit) => (JSON.stringify(JSON.parse(hit.body).messages).includes("toolu_x") ? answer("end_turn", says("Done.")) : answer("tool_use", calls("mcp__keraia__search", '{"q":"a"}', "toolu_x"))), { isOver: () => isOver, renewalMs: 300 });
    const links = await Promise.all([open(someone), open(someone), open(someone)]);
    try {
      await Promise.all(links.map((link) => take(link, { text: "Begin." })));
      isOver = true;
      const answers = await Promise.all(links.map((link) => take(link, { results: [{ id: "toolu_x", text: "X" }] })));
      assert.deepEqual(answers.map(textOf), ["Done.", "Done.", "Done."]);
      // The vendor has turned the first request away, and the client sent the same once more: that is counted.
      for (const events of answers) assert.ok(stopOf(events).unasked <= 1);
      assert.deepEqual([someone.renewals, someone.isSignedIn()], [[true], true]);
    } finally {
      await Promise.all(links.map((link) => link.close()));
    }
  });

  test("AGENT-21 a login that cannot be renewed is `auth`, with the command", options, async () => {
    let isOver = false;
    await using someone = await person(() => answer("tool_use", calls("mcp__keraia__search", '{"q":"a"}', "toolu_x")), { isOver: () => isOver });
    const link = await open(someone);
    await take(link, { text: "Begin." });
    // Somebody has used the token up elsewhere.
    const file = join(someone.home, ENTRY);
    const saved = JSON.parse(readFileSync(file, "utf8")) as { claudeAiOauth: { refreshToken: string } };
    saved.claudeAiOauth.refreshToken = "sk-ant-ort01-OLD";
    writeFileSync(file, JSON.stringify(saved));
    isOver = true;
    const restarted = open(someone).then((fresh) => take(fresh, { text: "Begin." }));
    await assert.rejects(restarted, (thrown: { failure: ProviderFailure }) => thrown.failure.kind === "auth" && thrown.failure.detail.includes("claude auth login"));
    await link.close();
  });
});

// ---- The laws of all clients

const OURS = "mcp__keraia__";
/** What the client adds, and no switch turns off: two lines about itself, the date, the address of the account. */
const ADDED = [/^x-anthropic-billing-header: /, /^You are a Claude agent, built on Anthropic's Claude Agent SDK\.$/, /^Today's date is \d{4}-\d{2}-\d{2}\.$/, /^<system-reminder>\nAs you answer the user's questions, you can use the following context:\n# userEmail\n/];
type Block = Record<string, any>;
const blocksOf = (content: string | Block[]): Block[] => (typeof content === "string" ? [{ type: "text", text: content }] : content).filter((block) => block["type"] !== "text" || !ADDED.some((added) => added.test(String(block["text"]).trim())));

function read_(body: string): Asked {
  const { model, system, tools, messages } = JSON.parse(body) as { model: string; system: Block[]; tools: Block[]; messages: { role: string; content: string | Block[] }[] };
  const items = messages.flatMap(({ role, content }) => blocksOf(content).flatMap((block): Item[] => {
    switch (block["type"]) {
      case "text": return [role === "assistant" ? { model: block["text"] } : { user: block["text"] }];
      case "tool_use": return [{ call: block["id"], name: String(block["name"]).replace(OURS, ""), arguments: block["input"] }];
      case "tool_result": return [{ result: block["tool_use_id"], text: blocksOf(block["content"]).map(({ text }) => text).join(""), error: block["is_error"] === true }];
      default: return [];
    }
  }));
  // The client sorts the tools by their names. The laws ask for all of them, unchanged, in the order of their own list.
  const place = ({ name }: { name: string }) => LAW_TOOLS.findIndex((tool) => tool.name === name);
  const offered = tools.map(({ name, description, input_schema: parameters }) => ({ name: String(name).replace(OURS, ""), description: String(description), parameters: parameters as unknown })).sort((a, b) => place(a) - place(b));
  return { model, system: blocksOf(system).map(({ text }) => text).join(""), tools: offered, items };
}

/** The same calls get other names each time, as the vendor does it. */
function said({ text, calls: made = [], ends, pauseMs = 0 }: Says): Answer {
  const reason = ends === undefined ? (made.length > 0 ? "tool_use" : "end_turn") : { end: "end_turn", length: "max_tokens", refusal: "refusal", tool_use: "tool_use" }[ends];
  const events = eventsOf(claude.model, reason, [...(text === undefined ? [] : [says(text)]), ...made.map(({ id, name, arguments: input }) => calls(`${OURS}${name}`, JSON.stringify(input), id))]);
  if (pauseMs === 0) return sse(events);
  const until = events.findIndex(({ type }) => type === "content_block_stop");
  return (response) => {
    const write = (some: typeof events) => response.write(some.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
    response.writeHead(200, { "content-type": "text/event-stream" });
    write(events.slice(0, until));
    const timer = setTimeout(() => { write(events.slice(until)); response.end(); }, pauseMs);
    response.on("close", () => clearTimeout(timer));
  };
}

function underTest(program: string | undefined, skip: string | false): ClientUnderTest {
  return {
    id: claude.provider, model: claude.model, address: ADDRESS, skip,
    async place(reply, login = "good") {
      const seen: Asked[] = [];
      const someone = await person((hit) => said(reply(seen[seen.push(read_(hit.body)) - 1]!, seen.length - 1)), {
        ...(program !== undefined && { program }), ...(login === "expired" && { expiresAt: 1_700_000_000_000 }), ...(login === "key" && { pays: "key" }), isSignedOut: login === "none",
      });
      return {
        env: someone.env, confinement: someone.confinement, asked: () => seen, heard: () => JSON.stringify(someone.server.hits), renewals: () => someone.renewals.length, loginWorks: someone.isSignedIn,
        [Symbol.asyncDispose]: () => someone[Symbol.asyncDispose](),
      };
    },
  };
}

const standIn = join(mkdtempSync(join(tmpdir(), "keraia-test-stand-in-")), "claude");
writeFileSync(standIn, `#!/bin/sh\nexec '${process.execPath}' '${join(import.meta.dirname, "../support/stand-in-claude.ts")}' clean /dev/null /dev/null "$@"\n`, { mode: 0o755 });
after(() => rmSync(join(standIn, ".."), { recursive: true, force: true }));

clientLaws("the stand-in for Claude Code", underTest(standIn, process.platform !== "darwin" ? "clients can be confined only on macOS" : !hasOpenssl() && "openssl is not installed"));
clientLaws("the installed Claude Code", underTest(undefined, options.skip));

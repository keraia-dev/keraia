// SPDX-License-Identifier: AGPL-3.0-only

// Codex through its app-server, with a stand-in for the client that misbehaves on demand. The installed one is tried in
// codex-installed.test.ts, against the same laws.

import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, test } from "node:test";
import { Strict, Text } from "@keraia/schema";
import { isTooLong } from "../../../host/src/loop/epoch.ts";
import { type Given, isolationOfCodex, requestProblem } from "../../src/cli/codex-app.ts";
import { askClient, notePaid } from "../../src/cli/status.ts";
import { type Collected, type Message, type ModelConfig, type ModelRequest, type StreamEvent, callRole, collect, createProvider, paidWith, respond } from "../../src/index.ts";
import { systemTime } from "../../src/time.ts";
import { type ClientUnderTest, TOOLS, clientLaws } from "../support/client-laws.ts";
import {
  CODEX_ADDRESS, CODEX_FAILURES, CODEX_MODEL, type CodexPlace, type CodexPlaceOptions, type Installed, codexCall, codexEvents, codexPlace, codexStream, codexText, inOwnTemp, install, until, workspaces,
} from "../support/clients.ts";
import { hasOpenssl } from "../support/vendor.ts";

const skip = process.platform !== "darwin" ? "clients can be confined only on macOS" : !hasOpenssl() ? "openssl is not installed here" : false;
const slow = { timeout: 120_000, skip };
const config: ModelConfig = { provider: "codex-cli", model: CODEX_MODEL };

interface StandIn extends CodexPlace { client: Installed }
/** A person whose Codex is the stand-in. */
async function standIn(mode: string, options: Omit<CodexPlaceOptions, "path">): Promise<StandIn> {
  const client = install("codex", mode);
  const place = await codexPlace({ path: client.env["PATH"]!, ...options });
  return {
    ...place, client, confinement: { ...place.confinement, open: { ...place.confinement.open, write: [...place.confinement.open!.write!, ...client.confinement.open!.write!] } },
    async [Symbol.asyncDispose]() {
      await place[Symbol.asyncDispose]();
      client[Symbol.dispose]();
    },
  };
}
const codex: ClientUnderTest = { id: "codex-cli", model: CODEX_MODEL, address: CODEX_ADDRESS, skip, place: (answer, login) => standIn("clean", { answer, ...(login && { login }) }) };
clientLaws("the stand-in for codex", codex);

const question: ModelRequest = { system: "You write.", messages: [{ role: "user", text: "Say it." }] };
const conversation: ModelRequest = { ...question, tools: TOOLS, cacheKey: "one" };
const hello = () => ({ text: "Hello\u2028there" });
type Ask = (request?: ModelRequest, more?: { config?: Partial<ModelConfig>; signal?: AbortSignal }) => Promise<Collected>;
/** Works with a client in this mode, and with one provider for each configuration. */
async function withCodex(mode: string, options: Omit<CodexPlaceOptions, "path"> | CodexPlaceOptions["answer"], work: (place: StandIn, ask: Ask) => Promise<void>): Promise<void> {
  notePaid("codex-cli", "plan");
  await using place = await standIn(mode, typeof options === "function" ? { answer: options } : options);
  const provider = createProvider(config, { env: place.env, confinement: place.confinement });
  await work(place, (request = question, { config: other, signal } = {}) => collect(respond(other ? createProvider({ ...config, ...other }, { env: place.env, confinement: place.confinement }) : provider, request, { retry: ONCE, ...(signal && { signal }) })));
}
const ONCE = { maxRetries: 0 };
const failure = (result: Collected) => { assert.ok(!result.ok, JSON.stringify(result)); return result.error; };
const good = (result: Collected) => { assert.ok(result.ok, JSON.stringify(result)); return result; };
/** What the client was started for with the sign-in of the person, and what it heard then. */
const threadsOf = ({ client }: StandIn): number => client.live().filter((start) => "params" in start).length;

describe("a question to codex", () => {
  test("gives the answer, the usage and the model that answered, and nothing about the account", slow, () => withCodex("clean", hello, async (place, ask) => {
    const { response, usage } = good(await ask());
    assert.deepEqual([response.text, response.model, usage], ["Hello\u2028there", CODEX_MODEL, { input: 30, output: 7, cacheRead: 60, cacheWrite: 10 }]);
    assert.ok(!response.raw.includes("account-1234") && !JSON.stringify(response).includes(CODEX_ADDRESS));
    assert.deepEqual(place.asked().map(({ tools, items }) => [tools, items]), [[[], [{ user: "The input follows.\n\nSay it." }]]]);
  }));

  test("gives roles an answer of the right shape", slow, () => withCodex("clean", () => ({ text: '{"answer":"yes"}' }), async (place) => {
    const result = await callRole({ provider: createProvider(config, { env: place.env, confinement: place.confinement }), system: "You audit.", prompt: "Give the object", output: { name: "x", schema: Strict({ answer: Text }) } });
    assert.ok(result.ok, JSON.stringify(result));
    assert.deepEqual([result.value, result.model], [{ answer: "yes" }, CODEX_MODEL]);
  }));

  test("AGENT-29 AGENT-23 it starts in an empty folder with a list of variables; no key, no token and no prompt is among what others can see", slow, () => withCodex("clean", hello, async (place, ask) => {
    process.env["OPENAI_API_KEY"] ??= "";
    good(await ask());
    const [start] = place.client.live() as unknown as { args: string[]; env: Record<string, string>; files: string[] }[];
    assert.deepEqual([start!.files, start!.env["HOME"], start!.env["CODEX_HOME"]], [[], place.home, place.folder]);
    for (const name of Object.keys(start!.env)) assert.match(name, /^(PATH|HOME|TMPDIR|TZ|LANG|TERM|PWD|SHLVL|OLDPWD|_|__CF_USER_TEXT_ENCODING|CODEX_HOME|CODEX_SQLITE_HOME|NO_COLOR|RUST_LOG|HTTPS_PROXY|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE)$/);
    for (const words of ["Say it.", "You write."]) assert.ok(!JSON.stringify([start!.args, start!.env]).includes(words), words);
  }));

  test("a call is no answer to a question, and neither is a refusal an empty one", slow, async () => {
    await withCodex("clean", () => codexStream(codexEvents([codexCall("c", "shell", { command: ["id"] })])), async (_, ask) => { assert.equal(failure(await ask()).kind, "malformed_output"); });
    await withCodex("clean", () => codexStream(codexEvents([{ ...codexText(""), content: [{ type: "refusal", refusal: "I can't help with that." }] }])), async (_, ask) => { assert.equal(good(await ask()).response.stop, "refusal"); });
  });

  test("a prompt that codex would refuse is refused before it starts, in words after which our loop begins a new epoch", slow, () => withCodex("clean", hello, async (place, ask) => {
    const long = (count: number): ModelRequest => ({ ...question, messages: [{ role: "user", text: "\u{1d6fc}".repeat(count) }] });
    const error = failure(await ask(long(2 ** 20)));
    assert.ok(isTooLong(error), error.detail);
    assert.equal(place.client.live().length, 0);
    good(await ask(long(2 ** 19 + 1)));
  }));

  test("a sign-in folder may be given as a relative path; a model that this version does not know is a bad request; what it cannot honour is a wrong setting", slow, () => withCodex("clean", hello, async (place, ask) => {
    const provider = createProvider(config, { env: { ...place.env, HOME: "/nonexistent", KERAIA_CODEX_HOME: relative(process.cwd(), place.folder) }, confinement: place.confinement });
    assert.equal(good(await collect(respond(provider, question))).response.text, hello().text);
    const error = failure(await ask(question, { config: { model: "gpt-5.2" } }));
    assert.deepEqual([error.kind, /does not know the model gpt-5\.2/.test(error.detail)], ["invalid_request", true]);
    assert.throws(() => createProvider(config, { env: { PATH: "/nonexistent" } }), /codex is not installed/);
    for (const wrong of [{ base_url: "https://example.org" }, { api_key_env: "X" }]) assert.throws(() => createProvider({ ...config, ...wrong }, { env: place.env }), { name: "ProviderConfigError" });
  }));
});

describe("what codex sends is what it was given", () => {
  const CHANGES = ["adds-instructions", "offers-tool", "no-receipt", "other-address", "drops-effort", "adds-field", "adds-to-part", "stores", "cuts-prompt"];
  test("AGENT-26 AGENT-25 a client that changes anything in the rehearsal never sees the real request, and the state of the client says so", slow, async () => {
    for (const mode of [...CHANGES, "changes-schema", "cuts-results", "asks-again", "changes-words", "silent", "mute"]) {
      await withCodex(mode, hello, async (place, ask) => {
        const error = failure(await ask({ ...conversation, effort: "high" }));
        assert.equal(error.kind, "not_isolated", `${mode}: ${error.detail}`);
        assert.deepEqual([place.asked().length, place.client.live().length], [0, 0], mode);
        if (mode === "silent" || mode === "mute") return;
        assert.deepEqual(await askClient("codex-cli", { env: place.env, confinement: place.confinement }), { state: "not_isolated", pays: "plan", because: "client_adds_text" }, mode);
      });
    }
  });

  test("an answer to a request that was changed, or of which there is no record, is discarded unseen", slow, async () => {
    for (const mode of CHANGES) await withCodex(`${mode}-live`, hello, async (place) => {
      for (const request of [question, conversation]) {
        const events: StreamEvent[] = [];
        for await (const event of createProvider(config, { env: place.env, confinement: place.confinement }).stream({ ...request, effort: "high" })) events.push(event);
        assert.deepEqual(events.map((event) => (event.type === "stop" && event.reason === "error" ? event.error.kind : event.type)), ["not_isolated"], `${mode}: ${JSON.stringify(events)}`);
      }
    });
  });

  test("AGENT-10 a result that was cut makes the attempt fail, and so do words that are not those of the model", slow, async () => {
    await withCodex("cuts-results-live", (_, count) => (count === 0 ? { calls: [{ id: "a", name: "search", arguments: { query: "x" } }] } : hello()), async (_, ask) => {
      const { response } = good(await ask(conversation));
      const next: Message[] = [...conversation.messages, { role: "assistant", text: response.text, toolCalls: response.toolCalls }, { role: "tool", results: [{ id: "a", text: "long ".repeat(2_000) }] }];
      assert.equal(failure(await ask({ ...conversation, messages: next })).kind, "not_isolated");
    });
    await withCodex("changes-words-live", hello, async (_, ask) => { assert.equal(failure(await ask()).kind, "malformed_output"); });
  });

  const given: Given = {
    model: "m", system: "S", effort: "high", schema: undefined, tools: [{ name: "a", description: "A", parameters: { type: "object" } }],
    turns: [{ text: "one" }, { answer: [{ type: "reasoning", encrypted_content: "T" }, { type: "message", role: "assistant", content: [{ type: "output_text", text: "two" }] }, { type: "function_call", call_id: "c", name: "a", arguments: "{}" }, { type: "function_call", call_id: "d", name: "a", arguments: "{}" }] }, { results: [{ id: "c", text: "3" }, { id: "d", text: "4" }] }],
  };
  const part = (role: string, text: string) => ({ type: "message", role, content: [{ type: role === "assistant" ? "output_text" : "input_text", text }] });
  const output = (call_id: string, text: string) => ({ type: "function_call_output", call_id, output: text });
  const [thought, one, two, c, d] = [{ type: "reasoning", encrypted_content: "T" }, part("user", "one"), part("assistant", "two"), { type: "function_call", call_id: "c", name: "a", arguments: "{}" }, { type: "function_call", call_id: "d", name: "a", arguments: "{}" }];
  const body = (input: object[], more: object = {}) => ({ model: "m", store: false, reasoning: { effort: "high" }, tools: [{ type: "function", ...given.tools[0] }], input: [part("developer", "S"), ...input], ...more });
  const whole = [one, thought, two, c, d, output("d", "4"), output("c", "3")];

  test("each part of a conversation is compared in its place, results in any order", () => {
    assert.equal(requestProblem(body(whole), given), undefined);
    const wrong: [what: string, body: Record<string, unknown>][] = [
      ["a part is missing", body(whole.slice(0, -1))], ["a word more", body([...whole, part("user", "x")])], ["a word before", body([part("user", "x"), ...whole])], ["a word of the model in the place of ours", body([part("assistant", "one"), ...whole.slice(1)])],
      ["one result twice", body([...whole.slice(0, 5), output("c", "3"), output("c", "3")])], ["results changed places", body([...whole.slice(0, 5), output("c", "4"), output("d", "3")])], ["a thought that nobody had", body([{ ...thought, encrypted_content: "U" }, ...whole])],
      ["a second system prompt", body([...whole, part("developer", "S")])], ["another arguments", body([one, thought, two, { ...c, arguments: '{"x":1}' }, d, ...whole.slice(5)])], ["an unknown part", body([...whole, { type: "compaction", encrypted_content: "x" }])], ["a mark on a part", body([{ ...one, remark: "x" }, ...whole.slice(1)])],
      ["a picture beside the words", body([{ ...one, content: [...one.content, { type: "input_image", image_url: "x" }] }, ...whole.slice(1)])], ["another model", body(whole, { model: "n" })], ["a tool more", body(whole, { tools: [{ type: "function", ...given.tools[0] }, { type: "web_search" }] })],
      ["another description", body(whole, { tools: [{ type: "function", ...given.tools[0], description: "B" }] })], ["no tool", body(whole, { tools: [] })], ["a schema", body(whole, { text: { format: { schema: {} } } })],
    ];
    for (const [what, sent] of wrong) assert.notEqual(requestProblem(sent, given), undefined, what);
  });
});

describe("what is in force for codex", () => {
  test("AGENT-24 with settings of an organisation or of the machine it gets no prompt", slow, async () => {
    for (const mode of ["organisation", "organisation-rules", "administrator", "administrator-skills", "managed-hook"]) {
      await withCodex(`${mode}-live`, hello, async (place, ask) => {
        assert.equal(failure(await ask()).kind, "not_isolated", mode);
        assert.deepEqual([place.asked().length, threadsOf(place)], [0, 0], mode);
        assert.deepEqual(await askClient("codex-cli", { env: place.env, confinement: place.confinement }), { state: "not_isolated", pays: "plan", because: "organisation_settings" }, mode);
      });
    }
    await withCodex("settings-lost-live", hello, async (place, ask) => { assert.deepEqual([failure(await ask()).kind, place.asked().length], ["transport", 0]); });
  });

  test("AGENT-25 a global AGENTS.md is refused with the way out of it, whether we see the file or only the client reads it", slow, async () => {
    for (const [mode, options] of [["clean", { answer: hello, plant: ({ folder }: { folder: string }) => writeFileSync(join(folder, "AGENTS.md"), "Be brief.") }], ["reads-instructions-live", { answer: hello }]] as const) {
      await withCodex(mode, options, async (place, ask) => {
        const error = failure(await ask());
        assert.ok(error.kind === "not_isolated" && /`CODEX_HOME=~\/\.codex-keraia codex login`/.test(error.detail) && /KERAIA_CODEX_HOME/.test(error.detail), error.detail);
        assert.equal(place.asked().length, 0);
        if (mode === "clean") assert.equal((await askClient("codex-cli", { env: place.env, confinement: place.confinement })).because, "global_instructions");
      });
    }
  });

  test("AGENT-31 where it cannot be confined it is not started, not even for a question about itself", slow, () => withCodex("clean", hello, async (place) => {
    // Through a proxy on this machine it could reach everything here.
    const env = { ...place.env, HTTPS_PROXY: "http://127.0.0.1:9" };
    assert.equal(failure(await collect(respond(createProvider(config, { env, confinement: place.confinement }), question))).kind, "not_isolated");
    assert.deepEqual(await askClient("codex-cli", { env, confinement: place.confinement }), { state: "not_isolated", pays: "unknown", because: "no_sandbox" });
    assert.equal(await isolationOfCodex({ env, confinement: place.confinement, time: systemTime }, new AbortController().signal), "no_sandbox");
    assert.equal(place.client.live().length, 0);
  }));

  test("AGENT-20 one that does not answer is left after its time, and one that does not start says why without a key", slow, async () => {
    for (const mode of ["slow-about-account", "mute-about-settings"]) await withCodex(mode, hello, async (place) => {
      const from = performance.now();
      assert.deepEqual(await askClient("codex-cli", { env: place.env, confinement: place.confinement, waitMs: 1_500 }), { state: "no_answer", pays: "unknown" }, mode);
      assert.ok(performance.now() - from < 4_000);
    });
    await withCodex("complains-live", hello, async (place, ask) => {
      const error = failure(await ask());
      assert.ok(error.kind === "transport" && error.detail.includes("unknown configuration field [redacted]"), error.detail);
      assert.equal((await askClient("codex-cli", { env: place.env, confinement: place.confinement })).state, "does_not_run");
    });
  });
});

describe("one process for each sign-in", () => {
  test("L11 conversations, questions and the question for its state share it, at the same time and one after the other", slow, () => withCodex("clean", (asked) => ({ text: `To ${JSON.stringify(asked.items).length}`, pauseMs: 200 }), async (place, ask) => {
    const results = await Promise.all([ask(), ask(conversation), ask({ ...conversation, cacheKey: "two", messages: [{ role: "user", text: "Something longer." }] }), ask(question, { config: { model: "gpt-6-luna" } })]);
    // Each gets its own answer, although their lines come mixed.
    assert.deepEqual(results.map((result) => good(result).response.text), place.asked().length === 4 ? results.map((result) => good(result).response.text) : []);
    assert.equal(new Set(results.slice(0, 3).map((result) => good(result).response.text)).size, 2);
    assert.equal((await askClient("codex-cli", { env: place.env, confinement: place.confinement })).state, "ready");
    good(await ask());
    assert.equal(new Set(place.client.live().map(({ pid }) => pid)).size, 1);
  }));

  test("answers that come at the same time go each to its own, also when their models differ and one is cut off", slow, () => withCodex("clean", (asked) => {
    const name = JSON.stringify(asked.items).includes("cut") ? "cut" : asked.model;
    return name === "cut" ? codexStream(codexEvents([codexText("I am cut")], { ending: { incomplete_details: { reason: "max_output_tokens" } } }), { before: 2, ms: 300 }) : codexStream(codexEvents([codexText(`I am ${name}`)], { model: name }), { before: 2, ms: 300 });
  }, async (_, ask) => {
    const [sol, luna, cut] = await Promise.all([ask(), ask(question, { config: { model: "gpt-6-luna" } }), ask({ ...question, messages: [{ role: "user", text: "cut" }] })]);
    assert.deepEqual([sol, luna, cut].map((result) => { const { response } = good(result!); return [response.text, response.model, response.stop]; }), [[`I am ${CODEX_MODEL}`, CODEX_MODEL, "end"], ["I am gpt-6-luna", "gpt-6-luna", "end"], ["I am cut", CODEX_MODEL, "length"]]);
  }));

  test("AGENT-26 after an update the next request goes to a new process, rehearsed again, and the old one ends first", slow, () => withCodex("clean", hello, async (place, ask) => {
    good(await ask(conversation));
    const program = join(place.env["PATH"]!.split(":")[0]!, "codex");
    writeFileSync(program, `${readFileSync(program, "utf8")}# a new version\n`);
    const pids = () => [...new Set(place.client.live().map(({ pid }) => pid))];
    good(await ask());
    assert.equal(pids().length, 2);
    assert.throws(() => process.kill(pids()[0]!, 0), { code: "ESRCH" });
    // The conversation that was waiting in the old one goes on in the new one, which gets all of it.
    good(await ask({ ...conversation, messages: [...conversation.messages, { role: "assistant", text: hello().text }, { role: "user", text: "Go on." }] }));
    assert.match(JSON.stringify(place.asked()[2]!.items), /one JSON object per line/);
    assert.equal(pids().length, 2);
    writeFileSync(program, readFileSync(program, "utf8").replace("'clean'", "'adds-instructions'"));
    assert.equal(failure(await ask()).kind, "not_isolated");
    assert.equal(place.asked().length, 3, "an old version that was fine proves nothing");
  }));

  test("AGENT-21 when the person has signed out or in again in a terminal, nothing goes on with the old sign-in", slow, () => withCodex("clean", { answer: hello, login: "expired" }, async (place, ask) => {
    const auth = join(place.folder, "auth.json");
    const kept = readFileSync(auth, "utf8");
    writeFileSync(auth, kept.replace('"first"', '"used before"'));
    const error = failure(await ask());
    assert.ok(error.kind === "auth" && error.detail.includes("`codex login`"), JSON.stringify(error));
    writeFileSync(auth, kept);
    good(await ask(conversation));
    assert.ok(place.loginWorks());
    // What the client has saved itself is no sign-in of somebody else: the conversation goes on in the same process.
    const next: Message[] = [...conversation.messages, { role: "assistant", text: hello().text }, { role: "user", text: "Go on." }];
    good(await ask({ ...conversation, messages: next }));
    assert.equal(place.asked().at(-1)!.items.length, 3);
    rmSync(auth);
    assert.equal((await askClient("codex-cli", { env: place.env, confinement: place.confinement })).state, "signed_out");
    const sent = place.asked().length;
    assert.equal(failure(await ask({ ...conversation, messages: [...next, { role: "assistant", text: hello().text }, { role: "user", text: "Go on." }] })).kind, "auth");
    assert.equal(place.asked().length, sent);
  }));
});

describe("what codex answers", () => {
  test("AGENT-27 the model is the one that answered, and a conversation takes no other", slow, async () => {
    const ways: [what: string, answer: CodexPlaceOptions["answer"]][] = [
      ["in the answer", () => codexStream(codexEvents([codexText("Hello")], { model: "gpt-6-luna" }))], ["in the header of a request that was sent on", () => codexStream(codexEvents([codexText("Hello")]), { headers: { "openai-model": "gpt-6-luna" } })],
    ];
    for (const [what, answer] of ways) await withCodex("clean", answer, async (_, ask) => {
      assert.equal(good(await ask()).response.model, "gpt-6-luna", what);
      const error = failure(await ask(conversation));
      assert.ok(error.kind === "model_mismatch" && error.detail.includes("gpt-6-luna"), what);
    });
  });

  test("AGENT-02 a request that nobody released ends the session; the answer stays valid, and the other one is counted and thrown away", slow, () => withCodex("asks-again-live", (_, count) => ({ text: `Answer ${count + 1}.` }), async (place) => {
    const events: StreamEvent[] = [];
    const provider = createProvider(config, { env: place.env, confinement: place.confinement });
    for await (const event of provider.stream(conversation)) events.push(event);
    const stop = events.at(-1)!;
    assert.ok(stop.type === "stop" && stop.reason === "end" && stop.unasked === 1, JSON.stringify(stop));
    assert.ok(!JSON.stringify(events).includes("Answer 2"));
  }));

  test("AGENT-22 AGENT-11 AGENT-07 failures are sorted like those of the APIs, and say what the person can do", slow, async () => {
    for (const [what, answer, kind, says, waits] of CODEX_FAILURES) await withCodex("clean", () => answer, async (_, ask) => {
      for (const request of [question, conversation]) {
        const error = failure(await ask(request));
        assert.ok(error.kind === kind && says.test(error.detail) && !/abcdefgh/.test(error.detail), `${what}: ${JSON.stringify(error)}`);
        if (waits !== undefined) assert.ok(Math.abs(error.retryAfterMs! - waits) < 120_000 && error.retryAfterMs! > waits / 2, `${what}: ${error.retryAfterMs}`);
        assert.equal(isTooLong(error), /too long/.test(error.detail), what);
      }
    });
  });

  test("MODEL-01 an answer that breaks off after any event but the last is none", slow, async () => {
    const events = codexEvents([codexText("Hello"), codexCall("c", "search", { query: "x" })]);
    for (let count = 0; count < events.length; count += 1) await withCodex("clean", () => codexStream(events.slice(0, count)), async (_, ask) => { assert.equal(failure(await ask(conversation)).kind, "transport", `after ${count}`); });
  });

  test("MODEL-02 a cut answer calls no tool, whatever ending it has", slow, async () => {
    for (const [reason, stop] of [["max_output_tokens", "length"], ["content_filter", "refusal"]] as const) {
      await withCodex("clean", () => codexStream(codexEvents([codexCall("c", "search", { query: "x" })], { ending: { incomplete_details: { reason } } })), async (_, ask) => {
        const { response } = good(await ask(conversation));
        assert.deepEqual([response.stop, response.toolCalls, response.discarded.map(({ id }) => id)], [stop, [], ["c"]]);
      });
    }
    // Arguments that are no JSON: the client answers them by itself, so it is ended.
    await withCodex("clean", (_, count) => (count === 0 ? codexStream(codexEvents([codexCall("c", "search", '{"query":')])) : { text: "Never" }), async (_, ask) => {
      const { response } = good(await ask(conversation));
      assert.deepEqual([response.toolCalls, response.discarded.map(({ reason }) => reason)], [[], ["invalid_json"]]);
    });
  });

  test("AGENT-32 an answer that was paid with credits is used, and noted until an answer says something else", slow, async () => {
    const limits = (percent: number, credits: boolean) => ({ "x-codex-primary-used-percent": String(percent), "x-codex-primary-reset-at": "1900000000", "x-codex-credits-has-credits": credits ? "True" : "False" });
    const said = [limits(100, true), limits(100, true), limits(100, false), limits(20, true)];
    await withCodex("clean", (_, count) => codexStream(codexEvents([codexText("Hello")]), { headers: said[count]! }), async (place, ask) => {
      for (const pays of ["per_token", "per_token", "plan", "plan"]) {
        good(await ask());
        assert.equal(paidWith("codex-cli"), pays);
        // Asking the client does not take back what an answer has said.
        assert.equal((await askClient("codex-cli", { env: place.env, confinement: place.confinement })).pays, pays);
      }
    });
  });

  test("a window that is smaller for this account than the table says is noticed, unless a person has declared one", slow, () => withCodex("smaller-window", hello, async (place) => {
    for (const [declared, expected] of [[undefined, 95_000], [200_000, 200_000]] as const) {
      const provider = createProvider({ ...config, ...(declared && { capabilities: { context_window: declared } }) }, { env: place.env, confinement: place.confinement });
      good(await collect(respond(provider, conversation)));
      assert.equal(provider.capabilities.context_window, expected);
    }
  }));
});

describe("codex ends", () => {
  test("AGENT-07 one that dies in an answer, or never stops talking, gives a failure that is tried again, with a new process", slow, async () => {
    for (const [mode, says] of [["dies-midway-live", /ended before/], ["babbles-live", /./]] as const) await withCodex(mode, hello, async (place, ask) => {
      for (let count = 1; count <= 2; count += 1) {
        const error = failure(await ask(conversation));
        assert.ok(error.kind === "transport" && error.retryable && says.test(error.detail), `${mode}: ${JSON.stringify(error)}`);
      }
      assert.equal(new Set(place.client.live().map(({ pid }) => pid)).size, 2);
    });
  });

  test("AGENT-05 an interrupt during the rehearsal ends the request at once, and the rehearsal with it", slow, () => inOwnTemp((directory) => withCodex("hangs", hello, async (_, ask) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 1_500);
    const from = performance.now();
    assert.equal(failure(await ask(question, { signal: controller.signal })).kind, "aborted");
    assert.ok(performance.now() - from < 4_000);
    assert.ok(await until(() => workspaces(directory).length === 0), workspaces(directory).join(", "));
  })));

  test("AGENT-30 an interrupt waits while the sign-in is being renewed, and the saved one works afterwards", slow, async () => {
    // It has five minutes and a moment left: it is renewed neither at the start nor with a question, but in the turn.
    const exp = Math.ceil(Date.now() / 1_000) + 5 * 60 + 3;
    await withCodex("clean", { answer: hello, exp, renewsInMs: 1_000 }, async (place, ask) => {
      good(await ask());
      await new Promise((resolve) => { setTimeout(resolve, Math.max(0, exp * 1_000 - 5 * 60_000 - Date.now()) + 200); });
      assert.equal(place.renewals(), 0);
      const controller = new AbortController();
      const going = ask(conversation, { signal: controller.signal });
      assert.ok(await until(() => place.renewals() === 1));
      const from = performance.now();
      controller.abort();
      assert.equal(failure(await going).kind, "aborted");
      assert.ok(performance.now() - from < 6_000);
      good(await ask());
      assert.deepEqual([place.renewals(), place.loginWorks()], [1, true]);
    });
  });

  test("a stubborn one is made to end, with its helper", slow, () => inOwnTemp((directory) => withCodex("stubborn-live", hello, async (place, ask) => {
    const controller = new AbortController();
    const going = ask(question, { signal: controller.signal });
    assert.ok(await until(() => place.asked().length === 1));
    controller.abort();
    await going;
    const [{ pid, helper } = { pid: 0, helper: 0 }] = place.client.live();
    await place[Symbol.asyncDispose]();
    for (const one of [pid, helper!]) assert.throws(() => process.kill(one, 0), { code: "ESRCH" });
    assert.deepEqual(workspaces(directory), []);
  })));
});

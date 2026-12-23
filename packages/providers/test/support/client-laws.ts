// SPDX-License-Identifier: AGPL-3.0-only

// The laws of the clients (docs/agents/design.md, section 8; LAWS.md), asked of every client in the same words: of a stand-in
// and of the installed one, always with an invented login and against a vendor on this machine. A client is described by
// what the tests need to know of it (`ClientUnderTest`): how to say an answer in the protocol of its vendor, and how to read
// what the vendor was asked.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { Confinement } from "../../src/cli/confine.ts";
import { asTranscript } from "../../src/cli/conversation.ts";
import { type Client, askClient, notePaid, paidWith } from "../../src/cli/status.ts";
import { type Message, type ModelRequest, type Provider, type StreamEvent, type ToolSpec, createProvider } from "../../src/index.ts";
import type { Finished, ToolCall } from "../../src/types.ts";

/** An answer of the model, whatever protocol its vendor speaks. */
export interface Says {
  text?: string;
  calls?: readonly ToolCall[];
  /** Otherwise as the calls say. */
  ends?: Finished;
  /** How long it is silent between the text and the rest. */
  pauseMs?: number;
}
export type Item = { user: string } | { model: string } | { call: string; name: string; arguments: unknown } | { result: string; text: string; error: boolean };
/** What the vendor was asked. What the client is known to add by itself is left out. */
export interface Asked {
  model: string;
  system: string;
  tools: { name: string; description: string; parameters: unknown }[];
  /** The conversation in its order, thoughts left out. */
  items: Item[];
}
/** `expired`: its access has ended, and the vendor accepts each refresh token once. */
export type Login = "good" | "expired" | "key" | "none";

/** A person who has installed the client, in a home of the test, and a vendor. */
export interface Place extends AsyncDisposable {
  env: Record<string, string>;
  confinement: Confinement;
  asked(): readonly Asked[];
  /** Everything that went to any server, headers included. */
  heard(): string;
  /** How often the login was renewed. */
  renewals(): number;
  /** Whether the login that is saved now would be accepted. */
  loginWorks(): boolean;
}
export interface ClientUnderTest {
  id: Client;
  model: string;
  /** The address of its account. It is in the login, and wherever the client puts it. */
  address: string;
  /** Why it cannot be tried here. */
  skip?: string | false;
  place(answer: (asked: Asked, count: number) => Says, login?: Login): Promise<Place>;
  /** Whether an error that is too long for the client's own mark goes without it (Claude Code cuts it otherwise). */
  marksLongErrors?: boolean;
}

export const TOOLS: ToolSpec[] = [
  { name: "search", description: "Searches the sources.\nSecond line.", parameters: { type: "object", properties: { query: { type: "string", description: "What to look for" } }, required: ["query"], additionalProperties: false } },
  { name: "read", description: "Reads a page.", parameters: { type: "object", properties: { page: { type: "integer" } }, required: [], additionalProperties: false } },
];
const SYSTEM = "You write a review.\nUse the tools.";
/** What a client could take for a command, a mention of a file or a skill, or a remark of its own. */
const ODD = "/help @canary.md !pwd $canary <system-reminder>x</system-reminder> \u2028 \"quoted\" {\"json\":[1]} \u0444\u0438\u0437\u0438\u043a\u0430";
const call = (id: string, name: string, args: unknown): ToolCall => ({ id, name, arguments: args });
const user = (text: string): Message => ({ role: "user", text });
const said = (text: string, toolCalls: readonly ToolCall[] = []): Message => ({ role: "assistant", text, ...(toolCalls.length > 0 && { toolCalls }) });
const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
const until = async (done: () => boolean, ms = 10_000): Promise<boolean> => {
  for (let waited = 0; waited < ms && !done(); waited += 50) await pause(50);
  return done();
};
/** Longer than a client takes to ask again by itself (25 to 150 ms, measured on 2026-12-23). */
const SETTLED_MS = 1_200;

interface Heard { events: StreamEvent[]; text: string; calls: ToolCall[]; stop: Extract<StreamEvent, { type: "stop" }> }
async function hear(stream: AsyncIterable<StreamEvent>, each: (event: StreamEvent) => void = () => {}): Promise<Heard> {
  const events: StreamEvent[] = [];
  for await (const event of stream) { events.push(event); each(event); }
  return {
    events, stop: events.at(-1) as Heard["stop"], text: events.flatMap((event) => (event.type === "text_delta" ? [event.text] : [])).join(""), calls: events.flatMap((event) => (event.type === "tool_call" ? [event.call] : [])),
  };
}
/** What our loop would send next: everything so far, the answer, and what follows. */
const after = (messages: readonly Message[], { text, calls }: Heard, ...next: Message[]): Message[] => [...messages, said(text, calls), ...next];
const resultsOf = (...results: [id: string, text: string, isError?: true][]): Message => ({ role: "tool", results: results.map(([id, text, isError]) => ({ id, text, ...(isError && { isError }) })) });

/** Values that must turn up nowhere, and the variables a person could have them in. */
const PLANTED = Object.fromEntries(["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN", "GEMINI_API_KEY", "GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY"].map((name) => [name, `planted-${name.toLowerCase().replaceAll("_", "-")}`]));

export function clientLaws(name: string, client: ClientUnderTest): void {
  const options = { timeout: 180_000, skip: client.skip ?? (process.platform === "darwin" ? false : "clients can be confined only on macOS") };
  const law = (title: string, work: () => Promise<void>) => test(title, options, async () => {
    notePaid(client.id, "plan");
    await work();
  });
  /** Works in one place with one provider, and sees to it that nothing stays open. */
  const inPlace = async (answers: readonly Says[] | ((asked: Asked, count: number) => Says), work: (tools: { place: Place; ask: (messages: readonly Message[], more?: Partial<ModelRequest>, signal?: AbortSignal, each?: (event: StreamEvent) => void) => Promise<Heard>; provider: Provider }) => Promise<void>, login: Login = "good") => {
    await using place = await client.place(typeof answers === "function" ? answers : (_, count) => answers[count] ?? { text: "Nobody has written this answer down." }, login);
    assert.equal(place.confinement.keychain, false, "L13: a client with an invented login reaches no keychain");
    const provider = createProvider({ provider: client.id, model: client.model }, { env: { ...PLANTED, ...place.env }, confinement: place.confinement });
    const cacheKey = `laws-${Math.random()}`;
    await work({ place, provider, ask: (messages, more, signal, each) => hear(provider.stream({ system: SYSTEM, messages, tools: TOOLS, cacheKey, ...more }, signal), each) });
  };

  describe(`${name} keeps the laws of the clients`, () => {
    law("L1 L2 L3 AGENT-04 one request for each release: a call waits here, and its result is what lets the next one go", () => inPlace(
      [{ text: "I look. ", calls: [call("c1", "search", { query: "a" }), call("c2", "search", { query: "a" })] }, { text: "Done." }, { text: "More." }],
      async ({ place, ask }) => {
        const first = [user("Begin.")];
        const one = await ask(first);
        assert.deepEqual([one.stop.reason, one.text, one.calls.map(({ name: tool, arguments: args }) => [tool, args])], ["tool_use", "I look. ", [["search", { query: "a" }], ["search", { query: "a" }]]]);
        // The calls are the last thing before the end: none of them is with the caller before the answer is complete.
        assert.deepEqual(one.events.slice(-3).map(({ type }) => type), ["tool_call", "tool_call", "stop"]);
        await pause(SETTLED_MS);
        assert.equal(place.asked().length, 1, "it waits");
        // In another order than the calls: each goes to its own by the name the vendor gave it.
        const [a, b] = one.calls.map(({ id }) => id) as [string, string];
        const second = after(first, one, resultsOf([b, "second"], [a, "first"]));
        const two = await ask(second);
        assert.deepEqual([two.stop.reason, two.text, two.stop.unasked], ["end", "Done.", undefined]);
        const three = await ask(after(second, two, user("Go on.")));
        assert.equal(three.text, "More.");
        await pause(SETTLED_MS);
        const asked = place.asked();
        assert.equal(asked.length, 3);
        // What the client had seen stays as it was, and only what is new came behind it.
        const begun: Item[] = [{ user: asTranscript(first) }];
        const went: Item[] = [...begun, { model: "I look. " }, { call: a, name: "search", arguments: { query: "a" } }, { call: b, name: "search", arguments: { query: "a" } }];
        assert.deepEqual(asked[0]!.items, begun);
        assert.deepEqual(asked[1]!.items.slice(0, went.length), went);
        assert.deepEqual(new Set(asked[1]!.items.slice(went.length).map((item) => JSON.stringify(item))), new Set([{ result: a, text: "first", error: false }, { result: b, text: "second", error: false }].map((item) => JSON.stringify(item))));
        assert.deepEqual(asked[2]!.items.slice(asked[1]!.items.length), [{ model: "Done." }, { user: "Go on." }]);
      },
    ));

    law("L3 AGENT-01 AGENT-09 a note goes behind the last result; a word of a person in the middle of a turn begins a new session with the whole conversation", () => inPlace(
      [{ calls: [call("c1", "search", { query: "a" })] }, { calls: [call("c2", "read", { page: 1 })] }, { text: "Yes." }],
      async ({ place, ask }) => {
        const first = [user("Begin.")];
        const one = await ask(first);
        const note: Message = { role: "user", text: "<kernel_message>checked</kernel_message>", aside: true };
        const second = after(first, one, resultsOf([one.calls[0]!.id, "found"]), note);
        const two = await ask(second);
        assert.deepEqual(place.asked()[1]!.items.at(-1), { result: one.calls[0]!.id, text: "found\n\n<kernel_message>checked</kernel_message>", error: false });
        const third = after(second, two, resultsOf([two.calls[0]!.id, "read"]), user("Stop reading. Write."));
        assert.equal((await ask(third)).text, "Yes.");
        assert.deepEqual(place.asked()[2]!.items, [{ user: asTranscript(third) }]);
      },
    ));

    law("L4 AGENT-10 AGENT-25 what it sends is our system prompt, our tools and the conversation, whole and unchanged", () => inPlace(
      [{ calls: [call("c1", "search", { query: ODD }), call("c2", "read", { page: "not a number", more: [null, 1.5] })] }, { text: "Done." }],
      async ({ place, ask }) => {
        const first = [user(ODD)];
        const one = await ask(first);
        // The arguments are not checked here, but at the gate.
        assert.deepEqual(one.calls.map(({ arguments: args }) => args), [{ query: ODD }, { page: "not a number", more: [null, 1.5] }]);
        const [long, error] = [`${ODD}\n${"long ".repeat(12_000)}end`, `${"error ".repeat(2_500)}end`];
        const two = await ask(after(first, one, resultsOf([one.calls[0]!.id, long], [one.calls[1]!.id, error, true])));
        assert.equal(two.text, "Done.");
        const asked = place.asked();
        for (const { model, system, tools } of asked) {
          assert.deepEqual([model, system.trim()], [client.model, SYSTEM]);
          assert.deepEqual(tools, TOOLS.map(({ name: tool, description, parameters }) => ({ name: tool, description, parameters })));
        }
        assert.deepEqual(asked[0]!.items, [{ user: `The input follows.\n\n${ODD}` }]);
        const texts = asked[1]!.items.flatMap((item) => ("result" in item ? [item] : []));
        assert.equal(texts[0]!.text, long);
        assert.ok(texts[1]!.text.endsWith(error), "a long error arrives whole");
        if (client.marksLongErrors) assert.ok(texts[1]!.error);
      },
    ));

    for (const [what, says] of [["the limit of its length", { text: "I", ends: "length" }], ["a refusal", { text: "I", ends: "refusal" }], ["a call of a tool that nobody offered", { text: "I", calls: [call("c1", "shell", { command: "id" })] }]] as [string, Says][]) {
      law(`L1 L5 AGENT-02 AGENT-03 after ${what} the session is not used again, and whatever it sent by itself is counted`, () => inPlace(
        (_, count) => (count === 0 ? says : { text: "Later." }),
        async ({ place, ask }) => {
          const first = [user("Begin.")];
          const one = await ask(first);
          assert.deepEqual([one.text, one.stop.reason], ["I", says.ends ?? "tool_use"], "the answer itself stays valid");
          assert.deepEqual(one.calls.map(({ name: tool }) => tool), (says.calls ?? []).map(({ name: tool }) => tool), "the gate will deny it");
          await pause(SETTLED_MS);
          const sent = place.asked().length;
          assert.ok(1 + (one.stop.unasked ?? 0) >= sent, `${sent} requests, and ${one.stop.unasked ?? 0} of them counted as its own`);
          const next = after(first, one, ...(one.calls.length > 0 ? [resultsOf([one.calls[0]!.id, "There is no such tool.", true])] : [user("Go on.")]));
          assert.equal((await ask(next)).text, "Later.");
          assert.deepEqual(place.asked().at(-1)!.items, [{ user: asTranscript(next) }]);
        },
      ));
    }

    law("L6 AGENT-05 after an interrupt nothing of it is passed on, and it asks nothing any more", async () => {
      await inPlace([{ text: "I look. ", pauseMs: 20_000, calls: [call("c1", "search", { query: "a" })] }, { text: "New." }], async ({ place, ask }) => {
        const controller = new AbortController();
        const from = performance.now();
        let told = 0;
        const { stop, calls, events } = await ask([user("Begin.")], {}, controller.signal, (event) => { if (event.type === "text_delta") { told = events_(event); controller.abort(); } });
        assert.ok(stop.reason === "error" && stop.error.kind === "aborted" && calls.length === 0);
        assert.ok(told > 0 && events.at(-2)!.type === "text_delta" && performance.now() - from < 60_000);
        await pause(SETTLED_MS);
        assert.equal(place.asked().length, 1);
        const next = [user("Begin."), { role: "user", text: "<kernel_message>interrupted</kernel_message>", aside: true } as const, user("Again.")];
        assert.equal((await ask(next)).text, "New.");
        assert.deepEqual(place.asked().at(-1)!.items, [{ user: asTranscript(next) }]);
      });
      // While calls wait, the loop needs nothing of the client: its session ends with the next request.
      await inPlace([{ calls: [call("c1", "search", { query: "a" })] }, { text: "New." }], async ({ place, ask }) => {
        const one = await ask([user("Begin.")]);
        const next = after([user("Begin.")], one, resultsOf([one.calls[0]!.id, "The person stopped this call.", true]), user("Again."));
        assert.equal((await ask(next)).text, "New.");
        await pause(SETTLED_MS);
        assert.equal(place.asked().length, 2);
      });
    });

    law("L7 AGENT-06 when the program is killed the client and its private folder are gone within 10 s: in an answer, while a call waits, and in a question", async () => {
      for (const phase of ["answers", "waits", "is asked"] as const) {
        const own = realpathSync(mkdtempSync(join(tmpdir(), "keraia-laws-")));
        await using place = await client.place(() => (phase === "waits" ? { calls: [call("c1", "search", { query: "a" })] } : { text: "I look. ", pauseMs: 60_000 }));
        const [script, given] = [join(own, "host.ts"), join(own, "given.json")];
        writeFileSync(script, HOST);
        writeFileSync(given, JSON.stringify({ config: { provider: client.id, model: client.model }, env: place.env, confinement: { ...place.confinement, open: { ...place.confinement.open, write: [...(place.confinement.open?.write ?? [])] } }, tools: phase === "is asked" ? [] : TOOLS }));
        const host = spawn(process.execPath, [script, given], { env: { ...process.env, TMPDIR: own }, stdio: ["ignore", "pipe", "inherit"] });
        try {
          let heard = "";
          host.stdout.on("data", (text: Buffer) => { heard += String(text); });
          assert.ok(await until(() => heard.includes(phase === "waits" ? "stop" : "text"), 90_000), `${phase}: ${heard}`);
          const started = descendants(host.pid!);
          assert.ok(started.length > 0 && workspaces(own).length > 0, "there is something to clear away");
          host.kill("SIGKILL");
          const left = () => [...started.filter(isAlive), ...workspaces(own)];
          assert.ok(await until(() => left().length === 0, 10_000), `${phase}: ${left().join(", ")} left`);
        } finally {
          host.kill("SIGKILL");
          rmSync(own, { recursive: true, force: true });
        }
      }
    });

    law("L8 AGENT-28 AGENT-29 AGENT-23 no address and no token is in an event or a raw answer, and no variable that could hold one is read", () => inPlace(
      [{ text: `Write to ${client.address.toUpperCase()}. `, calls: [call("c1", "search", { query: `mail ${client.address}` })] }],
      async ({ place }) => {
        const read = new Set<string>();
        const env = new Proxy({ ...PLANTED, ...place.env }, { get: (values, key) => { read.add(String(key)); return Reflect.get(values, key) as string; } });
        const provider = createProvider({ provider: client.id, model: client.model }, { env, confinement: place.confinement });
        const heard = await hear(provider.stream({ system: SYSTEM, messages: [user("Begin.")], tools: TOOLS, cacheKey: "l8" }));
        const all = JSON.stringify(heard.events);
        assert.ok(heard.stop.reason === "tool_use", all);
        assert.ok(!all.toLowerCase().includes(client.address.toLowerCase()), "the address left");
        assert.ok(heard.text.includes("[address removed]") && JSON.stringify(heard.calls).includes("[address removed]"));
        assert.deepEqual([...read].filter((variable) => /TOKEN|KEY|SECRET|PASSW|AUTH/i.test(variable)), []);
        for (const value of Object.values(PLANTED)) assert.ok(!all.includes(value) && !place.heard().includes(value), value);
      },
    ));

    law("L9 AGENT-23 a client that pays with a key does not start before the person has seen that", () => inPlace([{ text: "Paid." }], async ({ place, ask }) => {
      const { stop } = await ask([user("Begin.")]);
      assert.ok(stop.reason === "error" && stop.error.kind === "auth", JSON.stringify(stop));
      assert.equal(place.asked().length, 0);
      assert.equal(paidWith(client.id), "per_token", "the gate can say so");
      // Now somebody has asked it, and seen the answer.
      assert.deepEqual(await askClient(client.id, { env: place.env, confinement: place.confinement }), { state: "ready", pays: "per_token" });
      assert.equal((await ask([user("Begin.")])).text, "Paid.");
    }, "key"));

    law("L10 AGENT-20 AGENT-21 asking for its state sends nothing to a model, starts no login, and is over after 15 s", async () => {
      for (const [login, status] of [["good", { state: "ready", pays: "plan" }], ["none", { state: "signed_out", pays: "unknown" }]] as const) {
        await inPlace([], async ({ place, ask }) => {
          const from = performance.now();
          assert.deepEqual(await askClient(client.id, { env: { ...PLANTED, ...place.env }, confinement: place.confinement }), status);
          assert.ok(performance.now() - from < 20_000);
          assert.equal(place.asked().length, 0);
          for (const value of Object.values(PLANTED)) assert.ok(!place.heard().includes(value), value);
          if (login !== "none") return;
          const { stop } = await ask([user("Begin.")]);
          assert.ok(stop.reason === "error" && stop.error.kind === "auth" && / login`/.test(stop.error.detail), JSON.stringify(stop));
          assert.deepEqual([place.asked().length, place.renewals()], [0, 0]);
        }, login);
      }
    });

    law("L11 L12 AGENT-30 when four begin at once and the login has ended, it is renewed once, and the saved one works", () => inPlace(() => ({ text: "Done." }), async ({ place, provider }) => {
      const heard = await Promise.all([1, 2, 3, 4].map((i) => hear(provider.stream({ system: SYSTEM, messages: [user(`Begin ${i}.`)], tools: TOOLS, cacheKey: `l11-${i}` }))));
      assert.deepEqual(heard.map(({ text, stop }) => [text, stop.reason]), Array.from({ length: 4 }, () => ["Done.", "end"]), JSON.stringify(heard.map(({ stop }) => stop)));
      assert.deepEqual([place.renewals(), place.loginWorks()], [1, true]);
    }, "expired"));
  });
}
const events_ = (event: { text: string }): number => event.text.length;

/** A program that uses a client and is killed while it does. */
const HOST = `
import { readFileSync } from "node:fs";
import { createProvider } from ${JSON.stringify(join(import.meta.dirname, "../../src/index.ts"))};
const { config, env, confinement, tools } = JSON.parse(readFileSync(process.argv[2], "utf8"));
setInterval(() => {}, 1000);
for await (const event of createProvider(config, { env, confinement }).stream({ system: ${JSON.stringify(SYSTEM)}, messages: [{ role: "user", text: "Private" }], tools, cacheKey: "host" })) {
  console.log(event.type === "text_delta" ? "text" : event.type === "stop" ? "stop " + JSON.stringify(event) : event.type);
}
`;
const isAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const workspaces = (folder: string): string[] => (existsSync(folder) ? readdirSync(folder).filter((entry) => entry.startsWith("keraia-cli-")) : []);
/** Every process that this one has started, and those that they have started. The watchers belong to it: they have to go as well. */
function descendants(of: number): number[] {
  const lines = spawnSync("/bin/ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).stdout.trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number) as [number, number]);
  const found = [of];
  for (const parent of found) found.push(...lines.filter(([pid, ppid]) => ppid === parent && !found.includes(pid)).map(([pid]) => pid));
  return found.slice(1);
}

/** For what a client writes about itself while it is tried. */
export const readIf = (path: string): string => (existsSync(path) ? readFileSync(path, "utf8") : "");

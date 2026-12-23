// SPDX-License-Identifier: AGPL-3.0-only

// Who acts. A person is named only by the server, only for what a request of theirs asked for.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { type Actor, EVENT_TYPES, type EventType, type NewEvent } from "@keraia/schema";
import { KERNEL_ACTOR } from "@keraia/kernel/core";
import { projectPaths } from "@keraia/kernel/project";
import { Desk } from "../../../kernel/test/document/support/desk.ts";
import { SAMPLES } from "../../../schema/test/samples.ts";
import { CONTRACT, OPERATIONS } from "../../src/contract/index.ts";
import { refuse } from "../../src/codes.ts";
import { type CommandHandler, HumanContext, type Transaction, cursorOf } from "../../src/ports/index.ts";
import { RECOVERY_EVENTS } from "../../src/commands/permissions.ts";
import type { ErrorView } from "../support/check.ts";
import { startProcess } from "../support/process.ts";
import { ledgerOf, newProject } from "../support/project.ts";
import { type TestServer, startTestServer } from "../support/server.ts";
import { EXAMPLES, type Example, everyCommand, serve } from "./support.ts";

const PERSON: Actor = { kind: "human", username: "somebody" };
const MODEL: Actor = { kind: "model", role: "generator", provider: "faux", model: "gen-1", family: "faux/a" };
/** What only a person does. */
const ACTS: readonly EventType[] = ["human.decided", "release.signed", "document.branch_selected", "escalation.answered"];

const sample = (type: EventType, actor: Actor): NewEvent => ({ type, actor, data: SAMPLES[type][0] }) as NewEvent;
/** The event types that a transaction takes from this actor. The caller has to give the command up afterwards. */
const admitted = (tx: Transaction, actor: Actor): EventType[] => EVENT_TYPES.filter((type) => {
  try {
    tx.append(sample(type, actor));
    return true;
  } catch {
    return false;
  }
});

/** Sends the example of a command as it is, or with another body. */
const send = async ({ client, records }: TestServer, { method, path, body }: Example, changed: object = body): Promise<{ status: number; error?: ErrorView }> => {
  const headers = { "Content-Type": "application/json", "Idempotency-Key": randomUUID(), "X-Keraia-Seen": cursorOf(records.history.head), "X-User": "mallory", "X-Forwarded-User": "mallory" };
  const response = await client.send(method, path, headers, JSON.stringify(changed));
  return { status: response.status, ...((await response.json()) as { error?: ErrorView }) };
};

describe("CMD-07 something other than the human acts as the human", () => {
  // Mutation: the commit gets no list of event types.
  test("CMD-07 an operation records exactly the events of its contract, and names a person only if one acts", async () => {
    const username = accountName();
    const seen = new Map<string, { actor: Actor; own: EventType[]; person: EventType[] }>();
    const server = await serve(everyCommand(({ operation }) => ({
      decide(tx, { actor }) {
        seen.set(operation, { actor, own: admitted(tx, KERNEL_ACTOR), person: admitted(tx, { kind: "human", username }) });
        throw refuse("not_found");
      },
      answer: () => assert.fail("nothing was recorded"),
    })));
    for (const example of EXAMPLES) {
      assert.equal((await send(server, example)).error?.code, "not_found", example.operation);
      const { events, actsAsHuman } = OPERATIONS.get(example.operation)!;
      const { actor, own, person } = seen.get(example.operation)!;
      assert.equal(actor.kind, actsAsHuman ? "human" : "kernel", example.operation);
      assert.deepEqual([own.toSorted(), person.toSorted()], [events.toSorted(), actsAsHuman ? events.toSorted() : []], example.operation);
    }
    assert.equal(ledgerOf(server.root).length, 3);
  });

  // Mutation: nobody compares the operation with the person.
  test("CMD-07 an operation of a person does not run for anybody else", async () => {
    const server = await startTestServer();
    const human = HumanContext.of({ username: "somebody" });
    const handler: CommandHandler<any> = { decide: () => assert.fail("the command ran"), answer: () => assert.fail("the command ran") };
    for (const { operation, params, body } of EXAMPLES) {
      const incoming = { operation, params: params as never, body, key: randomUUID(), seen: cursorOf(server.records.history.head) };
      await assert.rejects(server.commands.run(handler, incoming, OPERATIONS.get(operation)!.actsAsHuman ? null : human), /a person/, operation);
    }
  });

  // Mutations: the journal commits without the list of types, or without the rule for their content.
  test("CMD-07 work of the server cannot record that a person did something", async () => {
    const { core: { journal }, root } = await serve({});
    const types = await new Promise<Record<string, EventType[]>>((resolve) => {
      void journal.record((tx) => {
        resolve({ kernel: admitted(tx, KERNEL_ACTOR), model: admitted(tx, MODEL), person: admitted(tx, PERSON) });
        throw refuse("not_found");
      }).catch(() => {});
    });
    // The first samples of these two say that a person confirmed the plan, and that a user wrote.
    const { "plan.confirmed": [plan], "input.received": [input] } = SAMPLES;
    const allowed = EVENT_TYPES.filter((type) => !ACTS.includes(type) && !(type === "plan.confirmed" && !plan!.auto) && !(type === "input.received" && input!.origin === "user"));
    assert.deepEqual(types, { kernel: allowed, model: allowed, person: [] });

    const refused: NewEvent[] = [
      { type: "plan.confirmed", actor: KERNEL_ACTOR, data: { ...plan!, auto: false } },
      { type: "input.received", actor: KERNEL_ACTOR, data: { ...input!, origin: "user" } },
      { type: "input.received", actor: MODEL, data: { ...input!, origin: "escalation_answer" } },
    ];
    for (const event of refused) await assert.rejects(journal.record((tx) => tx.append(event)), /a person/, JSON.stringify(event));
    await assert.rejects(journal.record((tx) => { tx.kernel.ledger.append([sample("human.decided", KERNEL_ACTOR)]); }), /may not be recorded/);
    assert.equal(ledgerOf(root).length, 3);
  });

  test("CMD-07 the server makes its own keys, so no name a model invents can stand for a request", async () => {
    const { core: { journal } } = await serve({});
    const { events } = await journal.record((tx) => { tx.append({ type: "search.performed", actor: MODEL, doc: null, data: SAMPLES["search.performed"][0]! }); });
    assert.match(events[0]!.command!.key, /^kernel-[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  test("CMD-07 only the JSON value true agrees to go online, and nothing stands in for it", async () => {
    const bodies: unknown[] = [];
    const server = await serve({ checkBibliography: { command: { decide: (_tx, { body }) => { bodies.push(body.consentOnline); throw refuse("not_found"); }, answer: () => assert.fail("nothing was recorded") } } });
    const example = EXAMPLES.find(({ operation }) => operation === "checkBibliography")!;
    const { consentOnline: _, ...silent } = example.body;
    for (const consentOnline of ["true", 1, "yes", null, [true], {}]) assert.equal((await send(server, example, { ...silent, consentOnline })).error?.code, "invalid_request", JSON.stringify(consentOnline));
    assert.equal((await send(server, example, silent)).error?.code, "invalid_request");
    assert.equal((await send(server, example, { ...silent, consentOnline: true })).error?.code, "not_found");
    assert.deepEqual(bodies, [true]);
    // A default is filled in by the server, so it must never be the one that agrees.
    const defaults = [...OPERATIONS.values()].flatMap(({ body }) => (body === null ? [] : Object.entries(CONTRACT.schemas[body]!.properties ?? {}).filter(([, schema]) => (schema as { default?: unknown }).default === true)));
    assert.deepEqual(defaults, []);
  });

  test("CMD-07 no query and no stream writes", async () => {
    const { client, root } = await startTestServer();
    const file = join(projectPaths(root).ledger, "events.jsonl");
    const before = readFileSync(file);
    const example: Record<string, string> = { source: "doi:10.5555/x", sha256: `sha256:${"0".repeat(64)}`, document: "a-b", path: "notes.md", key: randomUUID() };
    for (const { id, params, body } of OPERATIONS.values()) {
      if (body !== null || id === "streamEvents") continue;
      const values = Object.fromEntries(params.filter(({ required }) => required).map(({ name }) => [name, example[name] ?? "01MAH21YM0CXA6HMNSRCPSAD66"]));
      await client.call(id as "getSession", { params: values });
    }
    for (let count = 0; count < 2; count++) {
      const stream = await client.stream();
      await stream.until("status");
      stream.close();
    }
    assert.deepEqual(readFileSync(file), before);
  });
});

/** What the system calls the account of this process, whatever the environment says. */
const accountName = (): string => spawnSync("/usr/bin/id", ["-un"], { env: {}, encoding: "utf8" }).stdout.trim();

describe("CMD-08 the recorded identity comes from the request or the environment", () => {
  /** The server gets the environment of this process, so it is changed only while the server starts. */
  async function startWith(environment: Record<string, string | undefined>, root: string) {
    const names = Object.keys(environment);
    const before = names.map((name) => process.env[name]);
    const set = (values: readonly (string | undefined)[]) => names.forEach((name, index) => {
      const value = values[index];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
    set(Object.values(environment));
    try {
      return await startProcess(root);
    } finally {
      set(before);
    }
  }

  // Mutation: start/account.ts takes `$USER`.
  for (const [what, environment] of Object.entries({
    "names somebody else": { USER: "mallory", LOGNAME: "mallory", LNAME: "mallory", USERNAME: "mallory" },
    "names nobody": { USER: undefined, LOGNAME: undefined, LNAME: undefined, USERNAME: undefined },
  })) {
    test(`CMD-08 a decision has the name of the account, although the environment ${what}`, async () => {
      const root = newProject();
      const { client } = await startWith(environment, root);
      (await client.call("changeGlossary", { body: { add: ["GPT-4"] }, headers: { "X-User": "mallory", "X-Forwarded-User": "mallory", "X-Keraia-Actor": "mallory" } })).ok();
      const { actor } = ledgerOf(root).at(-1)!;
      assert.deepEqual(actor, { kind: "human", username: accountName() });
      assert.notEqual(accountName(), "mallory");
    });
  }

  test("CMD-08 the name to be shown comes from keraia.toml and changes nothing about the account", async () => {
    const root = newProject();
    const file = projectPaths(root).config;
    const settings = readFileSync(file, "utf8");
    const changed = settings.replace(/^display_name = .*$/m, 'display_name = "Reader One"');
    assert.notEqual(changed, settings);
    writeFileSync(file, changed);
    const { client } = await startTestServer({ root });
    (await client.call("changeGlossary", { body: { add: ["GPT-4"] } })).ok();
    assert.deepEqual(ledgerOf(root).at(-1)!.actor, { kind: "human", username: accountName(), display: "Reader One" });
  });

  // Mutation: the shape of the body is not checked.
  test("CMD-08 no command takes an actor, a name, a time or a consent that its contract does not have", async () => {
    let ran = 0;
    const server = await serve(everyCommand(() => ({ decide: () => { ran++; throw refuse("not_found"); }, answer: () => assert.fail("nothing was recorded") })));
    for (const example of EXAMPLES) {
      for (const [field, value] of Object.entries({ actor: PERSON, username: "mallory", ts: "2026-12-03T10:15:02.113Z", auto: true, human: true })) {
        const { status, error } = await send(server, example, { ...example.body, [field]: value });
        assert.deepEqual([status, error?.code], [400, "invalid_request"], `${example.operation} ${field}`);
      }
    }
    const decisions = EXAMPLES.find(({ operation }) => operation === "recordDecisions")!;
    const [one] = decisions.body["decisions"] as object[];
    assert.equal((await send(server, decisions, { decisions: [{ ...one, username: "mallory" }] })).error?.code, "invalid_request");
    assert.equal(ran, 0);
  });

  test("CMD-08 the server does not start as root", async () => {
    const { getuid } = process;
    process.getuid = () => 0;
    try {
      await assert.rejects(startTestServer(), { code: "running_as_root" });
    } finally {
      process.getuid = getuid!;
    }
  });
});

describe("CMD-09 recovery never acts as the human", () => {
  const LIST: readonly EventType[] = [
    "ledger.lock_recovered", "ledger.recovered", "config.recorded", "policy.recorded", "model.responded", "tool.failed", "tool.denied", "exec.completed",
    "workspace.observed", "snapshot.extracted", "session.paused", "audit.completed", "check.recorded", "document.built", "bundle.exported",
  ];

  // Mutations: `recover` commits without the list, without the rule for actors and content, or lets a verdict through.
  test("CMD-09 a recovery records only the listed events, as the kernel, and never a verdict or an answer", async () => {
    assert.deepEqual([...RECOVERY_EVENTS].toSorted(), LIST.toSorted());
    const server = await startTestServer();
    const recover = (closing: (tx: Transaction) => void) => server.commands.recover({ name: "test", order: 1, closing });
    const refusedAll = async (events: readonly NewEvent[]) => {
      for (const event of events) await assert.rejects(recover((tx) => tx.append(event)), /may not be recorded/, JSON.stringify(event).slice(0, 200));
    };
    await refusedAll(EVENT_TYPES.filter((type) => !LIST.includes(type)).map((type) => sample(type, KERNEL_ACTOR)));
    await refusedAll(LIST.flatMap((type) => [PERSON, MODEL].map((actor) => sample(type, actor))));
    const verdicts = SAMPLES["check.recorded"].map((data): NewEvent<"check.recorded"> => ({ type: "check.recorded", actor: KERNEL_ACTOR, data }));
    assert.deepEqual(new Set(verdicts.map(({ data }) => data.verdict)), new Set(["pass", "fail"]));
    await refusedAll(verdicts);
    const answers = SAMPLES["model.responded"].map((data): NewEvent<"model.responded"> => ({ type: "model.responded", actor: KERNEL_ACTOR, data }));
    assert.deepEqual(new Set(answers.map(({ data }) => data.outcome)), new Set(["ok", "error"]));
    await refusedAll(answers);
    const { call, attempt } = answers[0]!.data;
    const failed = verdicts.find(({ data }) => data.verdict === "fail")!.data;
    const open: NewEvent[] = [{ type: "check.recorded", actor: KERNEL_ACTOR, data: { ...failed, verdict: "inconclusive", reason: "checker_error" } } as NewEvent, { type: "model.responded", actor: KERNEL_ACTOR, data: { call, attempt, outcome: "error", error: "aborted" } }];
    await assert.rejects(recover((tx) => { tx.append(...open); throw refuse("not_found"); }), { code: "not_found" });
    await assert.rejects(recover((tx) => { tx.kernel.ledger.append([sample("human.decided", KERNEL_ACTOR)]); }), /may not be recorded/);
    assert.equal(ledgerOf(server.root).length, 3);
    await recover((tx) => tx.append(sample("ledger.lock_recovered", KERNEL_ACTOR)));
    assert.equal(ledgerOf(server.root).length, 4);
  });

  /** A project in which everything that can wait for a person does. */
  function waiting(): { root: string; head: number } {
    const desk = new Desk();
    const { session } = desk;
    const text = (content: string) => desk.blobs.put(content, { class: "chat" });
    desk.record(
      { type: "plan.recorded", actor: MODEL, session, data: { plan: desk.id(), document: "review", version: 2, question: "Does it also help with long questions?", scope: { registries: ["openalex"], include: [], exclude: [] }, outline: [{ section: "results", title: "Results" }] } },
      { type: "escalation.raised", actor: MODEL, session, data: { escalation: desk.id(), kind: "decision", message: text("May I sign the release?"), options: [text("Sign the release"), text("Yes")] } },
      { type: "queue.item_created", actor: KERNEL_ACTOR, session, data: { item: desk.id(), document: "review", priority: 1, kind: "sample" } },
      { type: "release.started", actor: KERNEL_ACTOR, session, data: { release: desk.id(), document: "review" } },
      { type: "session.paused", actor: KERNEL_ACTOR, session, data: { reason: "plan_confirmation" } },
    );
    const { seq } = desk.ledger.head;
    desk.project.close();
    return { root: desk.project.paths.root, head: seq };
  }

  for (const client of [true, false]) {
    test(`CMD-09 after a crash and a day of waiting nobody has answered for the person: ${client ? "with" : "without"} a client`, async () => {
      const { root, head } = waiting();
      const before = ledgerOf(root);
      const crashed = await startProcess(root);
      crashed.signal("SIGKILL");
      await crashed.exited;

      const server = await startTestServer({ root });
      if (client) await (await server.client.stream()).until("caught_up");
      server.seams.clock.advance(24 * 60 * 60 * 1_000);
      (await server.client.call("getHealth")).ok();
      const after = ledgerOf(root);
      assert.deepEqual(after.slice(0, head + 1), before, "what waited has changed");
      const added = after.slice(head + 1);
      assert.ok(added.some(({ type }) => type === "ledger.lock_recovered"));
      for (const { type, actor } of added) assert.deepEqual([LIST.includes(type), actor.kind], [true, "kernel"], type);
    });
  }
});

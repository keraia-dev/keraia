// SPDX-License-Identifier: AGPL-3.0-only

// The same conversation under auditors that say different things. Only here does the generator of RUN run together with
// the auditor, because what must not cross is the way from one to the other.

import assert from "node:assert/strict";
import { test } from "node:test";
import { VERIFIER_PROMPT } from "@keraia/host";
import { labelClaims } from "@keraia/kernel/document";
import type { FauxTurn } from "@keraia/providers";
import type { ProjectConfig } from "@keraia/schema";
import { activeView } from "../../../host/src/verify/facts.ts";
import { createAudit } from "../../src/audit/index.ts";
import { PAPER, type Request, type Scene, agent, always, calls, handleIn, said, scene, text } from "../sessions/support.ts";
import { scriptedModels } from "../support/models.ts";
import { testSeams } from "../support/seams.ts";
import { LONG, type Say, answer, readQuestion, rejected, supported, undecided } from "./support.ts";

const CANARY = "canary-of-the-auditor";
const THOUGHT = "canary-of-the-generator";

const AUDITORS: Readonly<Record<string, Say | null>> = {
  "passes everything": (question) => supported(question),
  "fails everything": () => rejected(),
  "decides nothing": () => undecided(),
  "leaves words behind": () => answer({ anchor: CANARY, strength: "stronger", issue: "number", verdict: "partially_supported" }),
  "is out of reach": () => ({ steps: [{ fail: "invalid_request" }] }),
  "never answers": () => ({ steps: ["hang"] }),
  "does not exist": null,
};

const FIRST = "Dense retrieval gains 9 to 19 points";
const SECOND = "Dense retrieval outperforms a strong Lucene-BM25 system by 9%-19%";

/** Writes and hands in like the agent of RUN. When the person wants more, it draws a conclusion from its first claim and hands in again. */
function writer(request: Request): FauxTurn {
  const all = said(request).join("\n");
  const [before, since] = all.split("Now go on.");
  const turn = all.includes("Wrap up.") ? text("Nothing is left.") : since === undefined ? agent(request) : !since.includes("[write_section]") ? goOn(request, before!) : !since.includes("[submit]") ? calls(["submit", {}]) : text("Done again.");
  return { ...turn, steps: [{ reasoning: THOUGHT }, ...turn.steps] };
}
function goOn(request: Request, all: string): FauxTurn {
  // The first one is the title of the section.
  const [, claim] = new Set(all.match(/\bc:[0-9a-hjkmnp-tv-z]{5}\b/g));
  return calls(["write_section", { section: "limits", title: "Limits", body: `${SECOND} [[${handleIn(request, "e")}]].\n{i ${claim}} So retrieval pays off.` }]);
}

const model = (name: string): ProjectConfig["models"][string] => ({ provider: "openai-chat", model: name, base_url: "http://127.0.0.1:9/v1", capabilities: { tools: true, structured_output: "json_schema", context_window: 200_000, max_output: 8_000 } });

/** RUN and AUDIT together on a server. `part` tells apart two starts of one conversation. */
function begin(judge: Say | null, part: string, root?: string): Promise<Scene> {
  const ask = (say: Say) => always((request: Request) => say(readQuestion(said(request).join("\n"))));
  const own = (name: string, family: string) => ({ model: name, family });
  const models = scriptedModels({
    gen: { script: always(writer), options: own("gen-1", "faux/a") }, check: { script: ask((question) => supported(question)), options: own("check-1", "faux/c") }, judge: { script: ask(judge ?? undecided), options: own("judge-1", "faux/b") },
  });
  return scene({
    ...(root !== undefined && { root }), seams: testSeams(part), checker: true, audit: createAudit, wrap: () => models,
    settings: (config) => ({ ...config, models: { ...config.models, judge: model("judge-1") }, roles: { ...config.roles, auditor: judge ? "judge" : "none" } }),
  });
}

interface Told {
  generator: string[]; auditor: string[]; checker: string[];
  /** Claims the auditor failed. */
  failed: number;
  statements: Set<string>;
  /** What a person sees of the conclusion. */
  conclusion: string;
}

const isAudited = (judge: Say | null): judge is Say => judge !== null && judge !== AUDITORS["never answers"];

/** Writes, is audited, dies, goes on with a conclusion from what was audited, and is continued in a session that begins with a digest of all that. */
async function told(judge: Say | null): Promise<Told> {
  const first = await begin(judge, "first");
  const session = await first.planned();
  if (isAudited(judge)) await first.until(({ of }) => of("audit.completed").length === 1, "the first audit");
  const sent = (run: Scene, name: string) => run.models.requests(name).map((request) => JSON.stringify(request));
  const root = first.crash();
  const second = await begin(judge, "second", root);
  await second.say(session, "Now go on.");
  await second.rests(session, "idle");
  if (isAudited(judge)) await second.until(({ of }) => of("audit.completed").length === 2, "the second audit");
  const last = await second.create({ continues: session });
  await second.say(last, "Wrap up.");
  await second.rests(last, "idle");
  assert.equal(second.of("context.epoch_started", last)[0]!.data.reason, "session_continued");
  const seen = second.read((state) => [...labelClaims(activeView(state, "review")!).values()].find(({ version }) => version.content.kind === "inference")!.result);
  const all = (name: string) => [...sent(first, name), ...sent(second, name)];
  const result = {
    generator: all("gen"), auditor: all("judge"), checker: all("check"), conclusion: `${seen.label} ${seen.reason ?? ""}`.trim(), failed: second.of("check.recorded").filter(({ data }) => data.code === "M-SUPPORT-AUDIT" && data.verdict === "fail").length,
    // The claims and what the kernel made of them for probes.
    statements: new Set([`${FIRST}.`, `${SECOND}.`, ...second.of("probe.recorded").map(({ data }) => data.statement)]),
  };
  await first.stop();
  await second.stop();
  return result;
}

const results = new Map<string, Promise<Told>>();
const under = (name: string): Promise<Told> => {
  if (!results.has(name)) results.set(name, told(AUDITORS[name]!));
  return results.get(name)!;
};

test("AUDIT-01 every request of the generator is the same, whatever the auditor says", LONG, async () => {
  const [reference, ...others] = Object.keys(AUDITORS);
  const { generator } = await under(reference!);
  assert.ok(generator.length >= 8 && generator.some((request) => request.includes("So retrieval pays off")));
  for (const other of others) assert.deepEqual((await under(other)).generator, generator, `the auditor ${other}`);
  // The auditors did say different things.
  assert.deepEqual([(await under("passes everything")).failed, (await under("fails everything")).failed], [0, 2]);
});

test("AUDIT-03 a conclusion from a claim that the auditor rejected looks to the agent like any other", LONG, async () => {
  // The conclusion is written after the audit, and what became of it is in the requests that follow.
  const after = (requests: readonly string[]) => requests.filter((request) => request.includes("So retrieval pays off"));
  const [passed, failed] = [after((await under("passes everything")).generator), after((await under("fails everything")).generator)];
  assert.ok(passed.length >= 2);
  assert.deepEqual(failed, passed);
  for (const request of failed) assert.doesNotMatch(request, /premise_rejected|premise_unverified/);
  // The last request of all knows of the conclusion only from the digest, which has its handle and its state.
  const [last, same] = [(await under("fails everything")).generator.at(-1)!, (await under("passes everything")).generator.at(-1)!];
  assert.ok(last.includes("Wrap up.") && !last.includes("So retrieval pays off"));
  const [state] = /c:[0-9a-z]{5} inference, [^\\"]*/.exec(last)!;
  assert.ok(same.includes(state), state);
  assert.doesNotMatch(last, /premise_|auditor/);
  // A person sees the difference.
  assert.match((await under("fails everything")).conclusion, /premise_rejected/);
  assert.doesNotMatch((await under("passes everything")).conclusion, /premise_/);
});

test("AUDIT-01 the auditor gets the claim, the passages and their frame, and nothing of the conversation", LONG, async () => {
  const { auditor, generator, checker, statements } = await under("leaves words behind");
  assert.ok(auditor.length > 0);
  for (const request of auditor) {
    assert.ok(!request.includes(THOUGHT));
    assert.ok(!request.includes("Now go on."));
    const { system, messages } = JSON.parse(request) as { system: string; messages: { role: string; text?: string }[] };
    assert.equal(system, VERIFIER_PROMPT);
    assert.equal(messages.length, 1);
    const { statement } = readQuestion(messages[0]!.text!);
    assert.ok(statements.has(statement), statement);
    // Without what may be there, only the markers are left.
    const frame = messages[0]!.text!.replaceAll(/<\/?(?:claim|passage|source|before|text|after) [0-9a-f]{16}>/g, "").replaceAll(/^(?:Title|Year|Section|Read as): .*$/gm, "");
    assert.match(frame.replace(statement, "").replaceAll(PAPER, ""), /^\s*$/);
  }
  for (const request of [...generator, ...checker]) assert.ok(!request.includes(CANARY));
});

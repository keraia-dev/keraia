// SPDX-License-Identifier: AGPL-3.0-only

// The two computations of a label against each other: the one of the kernel, which the server serves, and ORACLE, which
// was written from the documents alone. SEEDS, STEPS and FROM in the environment make the walk longer.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { labelClaims } from "@keraia/kernel/document";
import type { NewEvent } from "@keraia/schema";
import type { AllowedAction } from "../../src/contract/index.ts";
import { ClaimRules } from "../../src/ports/index.ts";
import { PERSON } from "./events.ts";
import { oracle } from "./oracle.ts";
import { DENSE, Desk, TEXT } from "./support.ts";
import { walk } from "./walk.ts";

const setting = (name: string, otherwise: number): number => Number(process.env[name] ?? otherwise);
const [SEEDS, STEPS, FROM] = [setting("SEEDS", 30), setting("STEPS", 50), setting("FROM", 1)];

/** A long walk takes as long as it takes. */
const PATIENCE_MS = 60_000 + SEEDS * 5_000;

const told = (label?: string, by?: string, missing: readonly string[] = []): string => [label ?? "none", by, [...new Set(missing)].toSorted().join("+")].filter(Boolean).join(" ");

test("the kernel and the oracle give every claim of every history the same label", { timeout: PATIENCE_MS }, () => {
  let compared = 0;
  const met = new Set<string>();
  for (let seed = FROM; seed < FROM + SEEDS; seed++) {
    walk(seed, STEPS, (desk, done) => {
      const kernel = labelClaims(desk.view);
      const own = oracle(desk.ledger.events, "review", desk.session);
      const story = () => `seed ${seed}\n${done.slice(-15).join("\n")}`;
      for (const [id, { version, result }] of kernel) {
        const mine = own.get(id);
        const label = result.label === "none" ? undefined : result.label;
        assert.equal(told(mine?.label, mine?.by, mine?.missing), told(label, result.by, result.missing), `${version.content.kind}, ${story()}`);
        if (label === "rejected") assert.ok(result.reason === undefined ? mine!.reasons.length === 0 : mine!.reasons.includes(result.reason), `${result.reason} is not among ${mine!.reasons.join()}, ${story()}`);
        met.add(`${version.content.kind} ${label} ${result.by ?? ""}`);
        compared++;
      }
      assert.equal([...own.values()].filter(({ label }) => label !== undefined).length, [...kernel.values()].filter(({ result }) => result.label !== "none").length, story());
    });
  }
  assert.ok(compared > SEEDS * STEPS, `${compared} comparisons`);
  // A walk that never gets anywhere proves nothing.
  if (SEEDS >= 30) for (const label of ["paraphrase verified M", "paraphrase verified H", "paraphrase accepted_unverified", "paraphrase unverified ", "paraphrase pending ", "paraphrase rejected M", "quote verified D", "quote rejected D", "inference verified H", "inference pending ", "absence verified D", "authorial authorial "]) assert.ok([...met].some((one) => one.startsWith(label)), `${label} never came up: ${[...met].join(", ")}`);
});

test("an action is offered exactly if recording it does to the label what it says", { timeout: PATIENCE_MS }, () => {
  let tried = 0;
  for (let seed = FROM; seed < FROM + SEEDS; seed++) {
    walk(seed, STEPS, (desk, done, { pick, chance }) => {
      if (!chance(0.5)) return;
      const live = [...labelClaims(desk.view).values()].filter(({ result, claim }) => result.label !== "none" && claim.handle);
      if (live.length === 0) return;
      const status = pick(live);
      const handle = status.claim.handle!;
      const { kind } = status.version.content;
      const rules = new ClaimRules(desk.view, "test");
      const offered = rules.actions(status);
      const before = rules.decision(status.version)?.data.decision;
      const refused = rules.verdict(status.version);
      const has = (decision: AllowedAction["decision"]) => offered.some((action) => action.decision === decision);
      const wanted = pick(["sign", "accept_unverified", "override"] as const);
      const story = () => `${wanted} ${handle} (${kind}, ${status.result.label}), seed ${seed}\n${done.slice(-12).join("\n")}`;
      if (wanted === "override") {
        const action = offered.find(({ decision }) => decision === "override");
        if (!action) return;
        const result = rules.sources(status.version).find(({ code, source }) => code === action.check && source === action.source)?.result?.data;
        assert.ok(result && "reason" in result, story());
        const { claim, version, hash } = desk.view.claim(handle)!.current;
        const observed = { verdict: result.verdict, reason: result.reason };
        desk.record({ type: "human.decided", actor: PERSON, session: desk.session, data: { decision: "override", claim, version, on: hash, check: action.check!, source: action.source!, observed, reason: "It is the subject." } } as NewEvent);
        const after = new ClaimRules(desk.view, "test").sources(status.version).find(({ code, source }) => code === action.check && source === action.source);
        assert.equal(after?.lifted, true, story());
      } else if (wanted === "accept_unverified") {
        desk.decide(handle, wanted);
        if (before !== wanted) assert.equal(desk.label(handle).startsWith("accepted_unverified"), has(wanted), story());
      } else {
        const against = refused?.data.verdict === "fail" ? refused.data.check : undefined;
        if (against === undefined || kind !== "paraphrase") desk.decide(handle, "sign", PERSON); else desk.signAgainst(handle, against);
        const [label, by] = desk.label(handle).split(" ");
        // A signature on a conclusion waits for its premises, and under the author's own words it changes no label.
        const waits = kind === "inference" && status.premises.includes("pending");
        if (before !== "sign" && kind !== "authorial" && kind !== "absence" && !waits) assert.equal(label === "verified" && by === "H", has(wanted), story());
      }
      tried++;
    });
  }
  assert.ok(tried > SEEDS * 5, `${tried} decisions`);
});

/**
 * Where the documents say nothing, both sides had to choose. These are the choices, so that a change of one of them
 * fails here with a sentence and not somewhere in a walk.
 */
describe("what the documents leave open", () => {
  const paraphrase = (options: ConstructorParameters<typeof Desk>[0], paper: Partial<Parameters<Desk["paper"]>[0]> = {}) => {
    const desk = new Desk(options);
    const handle = desk.line(`It is better [[${desk.paper({ text: TEXT, section: "results", ...paper })[0]}]].`).handle!;
    const both = (): string => {
      const id = desk.view.claim(handle)!.id;
      const { label, by } = oracle(desk.ledger.events, "review", desk.session).get(id)!;
      const [kernel, kernelBy] = desk.label(handle).split(" ");
      assert.equal([label, by].filter(Boolean).join(" "), [kernel, ...(kernelBy && /^[DMH]$/.test(kernelBy) ? [kernelBy] : [])].join(" "));
      return desk.label(handle);
    };
    return { desk, handle, both };
  };

  test("the checker alone neither verifies a paraphrase nor keeps it pending (spec 6.8, against AUDIT-10)", () => {
    const { desk, handle, both } = paraphrase({ auditor: false });
    assert.match(both(), /^unverified/);
    desk.verdict(handle, "M-SUPPORT-CHECK", "pass");
    assert.match(both(), /^unverified/);
  });

  test("a verdict of the auditor against a claim whose source check is open does not show in the label (spec 6.8, against EVENTS.md on `signedAgainstAuditor`)", () => {
    const { desk, handle, both } = paraphrase({ auditor: true }, { checks: { "D-RETRACT": "registries_disagree" } });
    desk.verdict(handle, "M-SUPPORT-AUDIT", "fail");
    assert.match(both(), /^unverified/);
    desk.decide(handle, "accept_unverified");
    assert.match(both(), /^accepted_unverified/);
  });

  test("a failure rejects although another required check has no result yet", () => {
    const { both } = paraphrase({ auditor: true }, { checks: { "D-ID": "not_found", "D-RETRACT": null } });
    assert.match(both(), /^rejected D/);
  });

  test("a retraction stays until a registry says that it was reversed", () => {
    const { desk, handle, both } = paraphrase({ auditor: true });
    desk.verdict(handle, "M-SUPPORT-AUDIT", "pass");
    assert.match(both(), /^verified M/);
    desk.checkSource(DENSE, "D-RETRACT", "retracted");
    desk.checkSource(DENSE, "D-RETRACT", "pass");
    assert.match(both(), /^rejected D/);
    desk.checkSource(DENSE, "D-RETRACT", "reinstated");
    assert.match(both(), /^verified M/);
  });
});

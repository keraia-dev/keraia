// SPDX-License-Identifier: AGPL-3.0-only

// Where the numbers of the author come from (D-NUM-RUN): what a command has computed from somebody's data, what the agent
// had typed itself, and what it has computed from data of its own.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { EventData, Handle } from "@keraia/schema";
import { claimObligations, documentModel, labelClaims, ownNumbers, replay, render } from "../../src/document/index.ts";
import { Desk } from "./support/desk.ts";

const TABLE = "question,answered\n1,97.1\n2,97.5\n";
const LINE = "Our system answers 97.3 percent of the questions.";

type Found = Extract<EventData<"check.recorded">, { reason: unknown }>;
const lastCheck = (desk: Desk, claim: Handle): Found => desk.view.checksOf(desk.view.claim(claim)!.current, "D-NUM-RUN").at(-1)!.data as Found;
/** What the person who signs is told about the number 97.3, and which flags the claim has for it. */
function originOf(desk: Desk): string {
  const claim = desk.line(LINE).handle!;
  const { reason, numbers } = lastCheck(desk, claim);
  assert.deepEqual(numbers, [{ number: "97.3", origin: reason }]);
  assert.deepEqual(ownNumbers(desk.status(claim)), reason === "number_typed" || reason === "own_data" ? [reason] : []);
  assert.equal(desk.label(claim), "authorial", "nothing is refused");
  return reason;
}
const owed = (desk: Desk, claim: Handle) => claimObligations(desk.view, labelClaims(desk.view).values()).filter((obligation) => obligation.claim?.claim === desk.view.claim(claim)!.id);

describe("honest work needs no remark", () => {
  const cases: Record<string, (desk: Desk) => void> = {
    "data that a person has put there": (desk) => {
      desk.drop({ "measurements.csv": TABLE });
      desk.type("mean.py", "import pandas\nprint(pandas.read_csv('measurements.csv').answered.mean())");
      desk.shell("python mean.py", "mean 97.3\n");
    },
    "data that were there before the first session": (desk) => {
      desk.drop({ "measurements.csv": TABLE }, { at: "session_start" });
      desk.shell("python mean.py", "", { "out/mean.txt": "97.3" });
    },
    "a file that is too large to be recorded": (desk) => {
      desk.drop({}, { changesOmitted: 1 });
      desk.shell("python mean.py", "mean 97.3\n");
    },
    "a person's file that the agent has cleaned before any list showed it": (desk) => {
      desk.type("measurements.csv", TABLE, { before: desk.blobs.put(`${TABLE}3,\n`, { class: "work" }), by: "ws_edit" });
      desk.shell("python mean.py", "mean 97.3\n");
    },
    "a result that is written down after it was computed, and printed again": (desk) => {
      desk.drop({ "measurements.csv": TABLE });
      desk.shell("python mean.py", "mean 97.3\n");
      desk.type("table.md", "| system | 97.3 |");
      desk.shell("cat table.md # 97.3", "| system | 97.3 |\n");
    },
    "a script whose other lines are changed": (desk) => {
      desk.drop({ "measurements.csv": TABLE });
      desk.shell("python mean.py", "", { "report.txt": "mean 97.3\n" });
      desk.type("report.txt", "The mean is 97.3\n", { before: desk.view.state.runs.at(-1)!.data.changed[0]!.after!, by: "ws_edit" });
      desk.shell("cat report.txt", "The mean is 97.3\n");
    },
  };
  for (const [name, work] of Object.entries(cases)) test(name, () => {
    const desk = new Desk();
    work(desk);
    assert.equal(originOf(desk), "number_in_run");
  });
});

describe("a number that the agent had typed before a command printed it is no result", () => {
  const cases: Record<string, (desk: Desk) => void> = {
    "in the command": (desk) => { desk.shell("echo 'answered 97.3'", "answered 97.3\n"); },
    "in a script": (desk) => {
      desk.type("evaluate.py", "print('answered', 97.3)");
      desk.shell("python evaluate.py", "answered 97.3\n");
    },
    "in a table": (desk) => {
      desk.type("results.csv", "system,score\nours,97.3\n");
      desk.shell("python show.py results.csv", "", { "table.txt": "ours 97.3" });
    },
    "in a cell between other numbers": (desk) => {
      desk.type("results.csv", "seed,score,n\n1,97.3,5\n2,96.9,5\n");
      desk.shell("python best.py results.csv", "best: 97.3\n");
    },
    "in a line that it adds to a file of a person": (desk) => {
      desk.type("results.csv", `${TABLE}mean,97.3\n`, { before: desk.blobs.put(TABLE, { class: "work" }), by: "ws_edit" });
      desk.shell("tail -1 results.csv", "mean,97.3\n");
    },
    "in a command that failed, long ago": (desk) => {
      desk.shell("printf 97.3 > /nowhere", "");
      desk.continue();
      desk.shell("cat other.txt", "97.3");
    },
    "on another branch: the folder is the same": (desk) => {
      const own = desk.session;
      desk.session = desk.branch();
      desk.type("results.csv", "ours,97.3\n");
      desk.session = own;
      desk.shell("cat results.csv", "ours,97.3\n");
    },
    "and a second command that prints it again changes nothing": (desk) => {
      desk.shell("echo 97.3 > results.txt", "", { "results.txt": "97.3\n" });
      desk.shell("cat results.txt", "97.3\n");
    },
  };
  for (const [name, work] of Object.entries(cases)) test(name, () => {
    const desk = new Desk();
    desk.drop({ "questions.csv": "question\n1\n" });
    work(desk);
    assert.equal(originOf(desk), "number_typed");
  });
});

describe("a number computed when work/ held nothing but what the agent had made comes from its own data", () => {
  const cases: Record<string, (desk: Desk) => void> = {
    "a table that it has invented": (desk) => { desk.type("measurements.csv", TABLE); },
    "nothing at all": () => {},
    "a file that is gone is no data": (desk) => {
      desk.type("measurements.csv", TABLE);
      desk.drop({ "measurements.csv": null });
    },
    "what an interrupted command has left may be its own": (desk) => { desk.drop({ "half.csv": TABLE }, { at: "recovery", run: desk.id(), changesOmitted: 1 }); },
    "what a command has made": (desk) => { desk.shell("python simulate.py > measurements.csv", "", { "measurements.csv": TABLE }); },
  };
  for (const [name, work] of Object.entries(cases)) test(name, () => {
    const desk = new Desk();
    work(desk);
    desk.shell("python mean.py measurements.csv", "mean 97.3\n");
    assert.equal(originOf(desk), "own_data");
    // A file that comes later was no part of it.
    desk.drop({ "measurements-2.csv": TABLE });
    assert.equal(originOf(desk), "own_data");
    desk.shell("python mean.py measurements-2.csv", "mean 97.3\n");
    assert.equal(originOf(desk), "number_in_run");
  });
});

test("each number of a statement is listed once, and the most urgent origin is the reason", () => {
  const desk = new Desk();
  desk.type("simulate.py", "for seed in range(5): run(seed)");
  const run = desk.shell("python simulate.py", "mean 0.731 over 5 seeds");
  const claim = desk.line("The mean over 5 seeds was 0.731, and it was 0.731 again, below 0.9.").handle!;
  const { reason, flags, numbers, runs } = lastCheck(desk, claim);
  assert.deepEqual([reason, flags], ["number_typed", ["number_typed", "own_data"]]);
  assert.deepEqual(numbers, [{ number: "5", origin: "number_typed" }, { number: "0.731", origin: "own_data" }, { number: "0.9", origin: "number_not_in_run" }]);
  assert.deepEqual(runs!.map(({ exec, offset }) => [exec, offset]), [[run, 5]]);
  assert.match(desk.line("The mean was 0.731.").problems.at(-1)!.detail!, /"0\.731".*its data are your own\. The person who signs is told so\./);
  assert.match(desk.line("We used 5 seeds.").problems.at(-1)!.detail!, /You had typed "5" before/);
  assert.equal(desk.line("The mean was 0.732.").problems.at(-1)!.reason, "number_not_in_run");
  assert.equal(desk.line("The mean was high.").problems.length, 0);
});

test("the cells of a table are numbers, and a number with commas between its digits stays one", () => {
  const desk = new Desk();
  desk.drop({ "measurements.csv": TABLE });
  desk.shell("python count.py", "n,mean,low\n5,97.1,-0.5\n", { "sizes.txt": "There are 1,234.\nThe sum is 12,345.6, no more.\n", "list.json": "[8,0.25,1e-3]" });
  const origins = (line: string) => lastCheck(desk, desk.line(line).handle!).numbers!.map(({ number, origin }) => [number, origin === "number_in_run"]);
  assert.deepEqual(origins("Over 5 runs the mean was 97.1, or 0.25 of 1,234 and 12,345.6."), [["5", true], ["97.1", true], ["0.25", true], ["1,234", true], ["12,345.6", true]]);
  assert.deepEqual(origins("It was 234 for the first and 345.6 for the second."), [["234", false], ["345.6", false]]);
});

test("a simulation is allowed, and a person signs its numbers for what they are", () => {
  const desk = new Desk();
  desk.type("simulate.py", "import random\nn = 1000\nprint(n, 'draws, mean', sum(random.random() for _ in range(n)) / n)");
  desk.shell("python simulate.py", "1000 draws, mean 0.496");
  const claim = desk.line("In a simulation of 1000 draws the mean is 0.496.").handle!;
  const origins = ["number_typed", "own_data"] as const;
  const { claim: id, version } = desk.view.claim(claim)!.current;
  const open = [{ code: "unsigned_digits", claim: { claim: id, version }, origins: [...origins] }];
  assert.deepEqual(owed(desk, claim), open);
  assert.match(render(documentModel(desk.view)).files.find(({ path }) => path === "review.tex")!.text, / Statements with numbers that the agent had typed, or computed from data of its own: 1\./);
  desk.decide(claim, "sign");
  assert.deepEqual(owed(desk, claim), open, "whoever does not name the origin may not have been told");
  for (const one of origins) {
    desk.signOwn(claim, one);
    assert.deepEqual(owed(desk, claim), open, `${one} is half of it`);
  }
  desk.signOwn(claim, ...origins);
  assert.deepEqual(owed(desk, claim), []);
  assert.deepEqual(desk.status(claim).flags, ["digits", ...origins], "the reader is still told");
  desk.decide(claim, "sign");
  assert.deepEqual(owed(desk, claim), open, "the last signature counts");
});

test("a title with such a number needs the same signature", () => {
  const desk = new Desk();
  desk.shell("echo 97.3", "97.3");
  desk.write("A statement.", { section: "main", title: "We reach 97.3 percent" });
  const title = [...desk.view.claims.values()].find(({ slot }) => slot === "heading")!.handle!;
  desk.decide(title, "sign");
  assert.deepEqual(owed(desk, title).map(({ code, origins }) => [code, origins]), [["unsigned_digits", ["number_typed"]]]);
  desk.signOwn(title, "number_typed");
  assert.deepEqual(owed(desk, title), []);
});

test("who has no files of work/ cannot repeat the result, and does not call it wrong", () => {
  const desk = new Desk();
  desk.type("evaluate.py", "print(97.3)");
  desk.shell("python evaluate.py", "97.3");
  desk.line(LINE);
  const { events } = desk.ledger;
  const results = (read: (ref: { class: string; sha256: string }) => string | undefined) => [...replay(events, read)].flatMap(({ code, result }) => (code === "D-NUM-RUN" ? [result] : []));
  const text = (ref: { class: string; sha256: string }) => new TextDecoder().decode(desk.blobs.get(ref as Parameters<typeof desk.blobs.get>[0])!);
  assert.deepEqual(results(text), ["same"]);
  assert.deepEqual(results((ref) => (ref.class === "work" ? undefined : text(ref))), ["open"]);
});

test("property: origins are those of a second reading of the ledger, whatever happened in work/", () => {
  const VALUES = ["12", "34", "56"];
  for (let seed = 1; seed <= 60; seed++) {
    let x = seed;
    const pick = <T>(of: readonly T[]): T => of[(x = (x * 48271) % 2147483647) % of.length]!;
    const desk = new Desk({ seed });
    /** What happened, in order: a number typed, a number printed, or a file from elsewhere. */
    const past: { act: "typed" | "printed" | "guest"; value?: string }[] = [];
    for (let step = 0; step < 8; step++) {
      const value = pick(VALUES);
      const act = pick(["type", "echo", "print", "print", "drop", "gone"] as const);
      if (act === "type") { desk.type(`${pick(["a", "b"])}${step}.txt`, `x ${value} y`); past.push({ act: "typed", value }); }
      if (act === "echo") { desk.shell(`echo ${value}`, value); past.push({ act: "typed", value }, { act: "printed", value }); }
      if (act === "print") { desk.shell("python run.py", `result ${value}`); past.push({ act: "printed", value }); }
      if (act === "drop") { desk.drop({ [`${step}.csv`]: "data" }); past.push({ act: "guest" }); }
      if (act === "gone") desk.drop({ [[...desk.view.state.work.files.keys()].at(-1) ?? "none"]: null });
    }
    const claim = desk.line(`We saw ${VALUES.join(" and ")} in turn.`).handle!;
    const expected = VALUES.map((value) => {
      const [typed, printed, guest] = [past.findIndex((one) => one.act === "typed" && one.value === value), past.findIndex((one) => one.act === "printed" && one.value === value), past.findIndex(({ act }) => act === "guest")];
      const last = past.findLastIndex((one) => one.act === "printed" && one.value === value);
      const origin = printed < 0 ? "number_not_in_run" : typed >= 0 && typed < printed ? "number_typed" : guest >= 0 && guest < last ? "number_in_run" : "own_data";
      return { number: value, origin };
    });
    assert.deepEqual(lastCheck(desk, claim).numbers, expected, `seed ${seed}: ${JSON.stringify(past)}`);
  }
});

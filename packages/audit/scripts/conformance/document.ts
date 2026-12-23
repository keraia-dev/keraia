// SPDX-License-Identifier: AGPL-3.0-only

// One whole history: every check, label, table of fragments and file in it has to follow from what stands before it.

import type { BlobRef } from "@keraia/schema";
import { buildDocument } from "../../../kernel/src/document/index.ts";
import { Desk } from "../../../kernel/test/document/support/desk.ts";
import { example } from "../../../kernel/test/document/support/example.ts";
import { type Files, pretty } from "./files.ts";

function* blobRefs(value: unknown): Generator<BlobRef> {
  if (typeof value !== "object" || value === null) return;
  if ("sha256" in value && "class" in value) yield value as BlobRef;
  else for (const item of Object.values(value)) yield* blobRefs(item);
}

export function documentVectors(): Files {
  const { desk } = example();
  buildDocument(desk, { session: desk.session, out: desk.project.paths.out });
  const { events } = desk.ledger;
  const texts = textsOf(desk, "public", "source_text");
  return new Map([["vectors/origins.json", pretty(originVectors())], ["vectors/document.json", pretty({
    about: "A ledger with a claim of every kind, from the first event to a build. `events` are its lines as JSON; `blobs` the public blobs and the texts of sources by their SHA-256, as UTF-8. Every event `fragments.segmented`, every check of class D about a claim and `document.built` follow from the events before them by Annex A and C; the files of the build are blobs. The checks of sources and the verdicts of the auditor are made up and have no answers behind them.",
    events: [...events], blobs: texts,
  })]]);
}

const textsOf = ({ ledger: { events }, blobs }: Desk, ...classes: BlobRef["class"][]): Record<string, string> =>
  Object.fromEntries([...new Map([...events].flatMap((event) => [...blobRefs(event.data)]).filter((ref) => classes.includes(ref.class)).map((ref) => [ref.sha256, blobs.getText(ref)]))].sort(([a], [b]) => (a < b ? -1 : 1)));

/** A second history: what the agent types and runs in `work/`, what comes from elsewhere, and statements with the numbers. */
function originVectors() {
  const desk = new Desk();
  const lastFile = (path: string) => desk.view.state.work.files.get(path)!.at(-1)!.blob;
  desk.type("simulate.py", "for round in range(5): simulate(round)");
  desk.shell("python simulate.py > sums.csv", "12.5 in 5 rounds", { "sums.csv": "round,sum\n1,12.5\n" });
  desk.line("The sum is 12.5 after 5 rounds and below 20.");
  // A file of a person that the agent changes before any list has shown it.
  desk.type("measured.csv", "a,31\nb,35\n", { before: desk.blobs.put("a,31\nb,35\nc,\n", { class: "work" }), by: "ws_edit" });
  desk.shell("python mean.py", "", { "mean.txt": "mean 33" });
  desk.line("The mean is 33, and the sum is 12.5.");
  desk.type("mean.txt", "mean 33 of 2 values", { before: lastFile("mean.txt"), by: "ws_edit" });
  desk.shell("cat mean.txt sums.csv", "mean 33 of 2 values\nround,sum\n1,12.5\n");
  desk.line("The mean of 2 values is 33, and the sum is 12.5.");
  desk.shell("echo 97.3", "97.3");
  desk.line("Our system answers 97.3 percent of the questions.");
  return {
    about: "A ledger with commands and files in work/ and with statements whose numbers they print. `events` are its lines as JSON; `blobs` the texts of work/ by their SHA-256, as UTF-8 and without their salt. Every check D-NUM-RUN has to follow from the lines before it (Annex A.8).",
    events: [...desk.ledger.events], blobs: textsOf(desk, "work"),
  };
}

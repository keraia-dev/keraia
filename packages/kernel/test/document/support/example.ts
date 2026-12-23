// SPDX-License-Identifier: AGPL-3.0-only
import type { Handle } from "@keraia/schema";
import { Desk, auditor } from "./desk.ts";

export const RESULTS = "The dense retriever outperforms a strong Lucene-BM25 system largely by 9%-19% absolute in terms of top-20 passage retrieval accuracy, and α ≤ 0.05 holds for it in every one of the settings that we tried, whatever the length of the passages is.";
/** An anchor for all of it: a quotation is made of whole sentences. */
export const WHOLE = '"The dense retriever outperforms" … "length of the passages is."';
export const SECRET = "This closed article says that nothing of its text may be passed on to other people. It also reports that the effect vanishes at ten thousand pairs, which is a detail that only its readers know about and that must not leak anywhere.";

/** A document with a claim of every kind, one of each label, two sources of which one is closed. */
export function example() {
  const desk = new Desk({ auditor: true });
  const [open] = desk.paper({ text: RESULTS, section: "results" }) as [Handle];
  const [closed] = desk.paper({ id: "doi:10.1000/closed", text: SECRET, redistributable: false, csl: { type: "article-journal", title: "A closed article", author: [{ family: "Öster", given: "Åsa" }], issued: { "date-parts": [[2021]] } } }) as [Handle];
  const trace = desk.search("retrieval for chemistry", ["openalex", "dblp"], ["openalex"]);
  const { lines } = desk.write([
    `{q} [[${open} ${WHOLE}]]`,
    `Dense retrieval gains [[${open} = "9%-19%"]] on open data [[${open}]] [[${closed} "nothing of its text may be passed on"]].`,
    `It never fails [[${open}]].`,
    `It gains 77% [[${open}]].`,
    "",
    "We think that this matters, 100% & more: $x_1$ {a} \\input{x} ~ #1 ^.",
    `{n ${trace}} retrieval for chemistry exams`,
    `It vanishes at scale [[${closed}]].`,
  ].join("\n"));
  const at = (line: number) => lines.find((report) => report.line === line)!.handle!;
  const claims = { quote: at(1), value: at(2), refuted: at(3), typed: at(4), authorial: at(6), absence: at(7), waiting: at(8) };
  desk.verdict(claims.value, "M-SUPPORT-AUDIT", "pass", auditor());
  desk.verdict(claims.refuted, "M-SUPPORT-AUDIT", "fail", auditor());
  desk.verdict(claims.waiting, "M-SUPPORT-AUDIT", "inconclusive", auditor());
  const inference = desk.write(`{i ${claims.quote}} So it is worth a try.`, { section: "limits", title: "Limits" }).lines[1]!.handle!;
  desk.decide(inference, "accept_unverified");
  return { desk, open, closed, claims: { ...claims, inference } };
}

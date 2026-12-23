// SPDX-License-Identifier: AGPL-3.0-only
import type { Handle } from "@keraia/schema";
import { Desk, type Paper } from "./desk.ts";

const PARTS = [
  "The first part says that the method works well for short inputs, and it needs 5 ms for each of them when the cache is warm.",
  "The second part adds that it takes 5 ms again for long inputs, so that the length of the inputs does not matter \u6c49 at all here.",
] as const;
const PAGE = "https://example.org/start";

/** What `example` lacks: no auditor, pages and a named section, a page of the web that was read twice, a quotation from … to, a rejected title, characters without a command. */
export function corners() {
  const desk = new Desk({ title: "Corners & edges" });
  const second = [...PARTS[0]].length + 2;
  const end = second + [...PARTS[1]].length;
  const [one, two] = desk.paper({
    id: "doi:10.1000/pages", text: PARTS.join("\n\n"), csl: { type: "article-journal", title: "Speed \u6c49 & \u5b57 size" },
    structure: { pages: [[0, second], [second, end]], sections: [{ start: second, end, label: "3.1 Speed & size", kind: "results" }] },
  }) as [Handle, Handle];
  const page = (time: string, stored: Paper["stored"]): Handle => desk.paper({
    id: `url:${PAGE}`, origin: "web", csl: { type: "webpage", title: "A page", URL: PAGE }, stored: { url: PAGE, ...stored },
    text: `This page was read for the ${time} time, and it says again and again that everything is fine with the method that is described here.`,
  })[0]!;
  const [early, late] = [page("first", { fetchedAt: "2026-12-05T11:30:15.250Z", finalUrl: "https://example.org/end_1" }), page("second", {})];
  const { lines } = desk.write([
    `{q} [[${one} "The first part says" \u2026 "the cache is warm."]]`,
    `It takes [[${two} = "5 ms" in "takes 5 ms again"]] here.`,
    `The page says so [[${early}]] and so [[${late}]].`,
    "",
    "We think so.",
  ].join("\n"));
  const [title, glyph] = desk.write(`{q} [[${two} "The second part adds" \u2026 "does not matter \u6c49 at all here."]]`, { section: "limits", title: "Limits" }).lines;
  desk.decide(title!.handle!, "reject");
  const at = (line: number) => lines.find((report) => report.line === line)!.handle!;
  return { desk, claims: { results: lines[0]!.handle!, range: at(1), value: at(2), page: at(3), authorial: at(5), limits: title!.handle!, glyph: glyph!.handle! } };
}

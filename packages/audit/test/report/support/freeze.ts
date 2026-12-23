// SPDX-License-Identifier: AGPL-3.0-only

// Writes `frozen.json` anew: node --test packages/audit/test/report/support/freeze.ts
// Only for a new version of the report whose input needs something that the old one does not have.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { released } from "./scene.ts";

test("frozen.json", () => {
  const { head, events, excluded, text } = released().input;
  const texts: Record<string, string> = {};
  const find = (value: unknown): void => {
    if (typeof value !== "object" || value === null) return;
    if ("sha256" in value && "class" in value && (value.class === "public" || value.class === "source_text") && !excluded.some(({ blob }) => blob.sha256 === value.sha256)) {
      const found = text(value.sha256 as `sha256:${string}`);
      // The files of the builds are no part of a report.
      if (found !== undefined && found.length < 5_000 && !found.startsWith("%")) texts[value.sha256 as string] = found;
    }
    Object.values(value).forEach(find);
  };
  find(events.map(({ type, ...event }) => (type === "document.built" || !("data" in event) ? null : event.data)));
  const rows = (items: readonly unknown[]) => `[\n${items.map((item) => JSON.stringify(item)).join(",\n")}\n]`;
  writeFileSync(join(import.meta.dirname, "frozen.json"), `{"head": ${JSON.stringify(head)},\n"excluded": ${rows(excluded)},\n"texts": ${JSON.stringify(texts, null, 1)},\n"events": ${rows(events)}}\n`);
});

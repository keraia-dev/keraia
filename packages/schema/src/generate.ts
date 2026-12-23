// SPDX-License-Identifier: AGPL-3.0-only

// JSON Schema for third parties. TypeBox schemas are already JSON Schema objects; this
// module only names the files. Tuples are written in the draft-07 form, hence the dialect.

import type { TSchema } from "@sinclair/typebox";
import { BundleHead, DamageCorpus, ExcludedBlob, VerifyRefusal, VerifyReport } from "./bundle.ts";
import { CheckBibReport } from "./check-bib.ts";
import { Policy, ProjectConfig, RecordedConfig } from "./config.ts";
import * as entities from "./entities.ts";
import { EVENT_TYPES, LINES, RedactedEvent } from "./events.ts";
import { FetchRecord } from "./fetch.ts";

const ENTITIES = {
  ...Object.fromEntries((["Source", "Snapshot", "Fragment", "TextQuoteSelector", "TextStructure", "ExtractionResult", "SearchTrace", "ExecRun", "WorkspaceWrite", "WorkManifest", "Plan", "Claim", "Evidence", "Check", "DocumentIR"] as const).map((name) => [name, entities[name]])),
  FetchRecord, RedactedEvent, Policy, ProjectConfig, RecordedConfig, CheckBibReport, BundleHead, ExcludedBlob, VerifyReport, VerifyRefusal, DamageCorpus,
} satisfies Record<string, TSchema>;

/** File name relative to `schema/` → file text. Pure, so a test can compare it with what is committed. */
export function generateSchemas(): Map<string, string> {
  const files = new Map<string, string>();
  const add = (path: string, id: string, schema: TSchema) => files.set(path, `${JSON.stringify({
    $schema: "http://json-schema.org/draft-07/schema#", $id: id, $comment: "SPDX-License-Identifier: CC-BY-4.0. Generated from packages/schema; do not edit.", ...schema,
  }, null, 2)}\n`);
  for (const type of EVENT_TYPES) add(`events/${type}.json`, `keraia/event/${type}@1`, LINES[type]);
  for (const [name, schema] of Object.entries(ENTITIES)) add(`entities/${name}.json`, `keraia/entity/${name}@1`, schema);
  return files;
}

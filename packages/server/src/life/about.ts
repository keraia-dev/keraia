// SPDX-License-Identifier: AGPL-3.0-only

import { API_VERSION, type Capabilities, type Health, type OperationId } from "../contract/index.ts";
import type { Limits } from "../limits.ts";
import type { About, Core, Life, Records, Site } from "../ports/index.ts";
import { REPLACED, STATUS_GLYPHS, STATUS_WORDS, displayText } from "../text.ts";

export interface HealthDeps {
  readonly about: About;
  readonly life: Pick<Life, "status">;
  readonly projection: string;
  /** Absent as long as the ledger is being checked. */
  readonly opened: () => { readonly site: Site; readonly records: Records } | undefined;
}

export function healthOf({ about, life, projection, opened }: HealthDeps): Health {
  const { instance, pid, startedAt, version } = about;
  const now = life.status.state === "starting" ? undefined : opened();
  return {
    status: life.status, version, api: API_VERSION, projection, instance, pid, startedAt,
    ...(now && {
      project: { project: now.records.project.id, name: displayText(now.records.project.name), root: now.site.root },
      ledger: { events: now.records.history.head.seq + 1, bytes: now.records.history.bytes, format: "keraia/ledger@1", durability: now.records.durability },
    }),
  };
}

/** Says only what this server really has: what a session would get that begins now. The first one who asks waits until the sandbox was tested. */
export async function capabilitiesOf({ version, operations, limits, core }: { version: string; operations: readonly OperationId[]; limits: Limits; core: Pick<Core, "offered" | "shell" | "site"> }): Promise<Capabilities> {
  const sandbox = await core.shell.sandbox?.();
  const tools = core.offered(sandbox?.active === true);
  return {
    version, api: API_VERSION, operations, deprecated: [], authentication: "none", tools: tools.map(displayText),
    sandbox: sandbox?.active ? { active: true, kind: sandbox.kind, version: displayText(sandbox.version) } : { active: false, kind: "none" },
    webSearch: tools.includes("web_search") ? core.site.config.web.search : "none",
    limits: limits.published, text: { replaced: REPLACED, statusGlyphs: STATUS_GLYPHS, statusWords: STATUS_WORDS },
  };
}

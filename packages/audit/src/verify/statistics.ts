// SPDX-License-Identifier: AGPL-3.0-only

import type { LedgerEvent } from "@keraia/schema";
import { jcs } from "@keraia/kernel/core";
import { clopperPearson } from "@keraia/kernel/release";
import { type Findings, tryTo } from "./findings.ts";
import { auditResult } from "@keraia/kernel/release";
import { before } from "./signature.ts";

/** 8.1: the numbers of every audit follow from its checks and probes. `events` are full events. */
export function checkStatistics(events: readonly LedgerEvent[], findings: Findings): void {
  for (const { type, seq, data } of events) {
    if (type !== "audit.completed") continue;
    const { probes: { low, high, ...probes }, ...counts } = data;
    const differs = (detail: string) => findings.add("statistics", "counts_differ", { seq, detail });
    tryTo(() => {
      const { probes: { low: _low, high: _high, ...again }, ...right } = auditResult({ of: before(events, seq) }, data.audit);
      if (jcs({ ...counts, probes }) !== jcs({ ...right, probes: again })) differs(`the audit gives ${jcs({ ...right, probes: again })}`);
    }, differs);
    // The bounds belong to the numbers next to them. Whether those are right has been said.
    tryTo(() => {
      const bounds = clopperPearson(Math.min(probes.caught, probes.total), probes.total);
      if (jcs(bounds) !== jcs({ low, high })) findings.add("statistics", "interval_differs", { seq, detail: `${probes.caught} of ${probes.total} give ${bounds.low} to ${bounds.high}` });
    }, (detail) => findings.add("statistics", "interval_differs", { effect: "opens", seq, detail }));
  }
}

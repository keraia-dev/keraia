// SPDX-License-Identifier: AGPL-3.0-only

import { sha256 } from "@keraia/kernel/core";
import type { CheckBibReport } from "@keraia/schema";
import { type Finding, findingsOf } from "./findings.ts";
import { plain } from "./text.ts";

const LEVELS = { fail: "error", inconclusive: "warning", note: "note" } as const;

/** SARIF 2.1.0 as code scanning of GitHub reads it. Suggestions without urgency stay out, or they would pile up as alerts. */
export function sarifOf(report: CheckBibReport): object {
  const findings = findingsOf(report).filter(({ isUrgent }) => isUrgent).reverse();
  const rules = [...new Set(findings.map(({ rule }) => rule))].sort();
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json", version: "2.1.0",
    runs: [{
      tool: { driver: { name: "keraia-kernel check-bib", semanticVersion: report.version, rules: rules.map((rule) => ({ id: rule, shortDescription: { text: rule.replaceAll("_", " ") } })) } },
      automationDetails: { id: `keraia-check-bib/${uriOf(report.file.path)}/` },
      results: findings.map((finding) => ({
        ruleId: finding.rule, ruleIndex: rules.indexOf(finding.rule), level: LEVELS[finding.level], message: { text: messageOf(finding) },
        locations: [{ physicalLocation: { artifactLocation: { uri: uriOf(finding.file) }, region: { startLine: finding.line ?? 1 } } }],
        // The same finding stays the same alert when lines are added above it.
        partialFingerprints: { "keraiaReference/v1": sha256(JSON.stringify([finding.file, finding.key ?? finding.why, finding.rule])).slice(7, 39) },
      })),
    }],
  };
}

const uriOf = (path: string): string => path.split("/").map(encodeURIComponent).join("/");

export const messageOf = ({ key, why, facts, advice }: Finding): string => [`${key ? `${plain(key, 80)}: ` : ""}${why.map((one) => plain(one, 500)).join(" ")}`, ...facts.map((one) => plain(one, 500)), ...advice.map((one) => `Suggested: ${plain(one, 500)}`)].join("\n");

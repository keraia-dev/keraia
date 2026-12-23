// SPDX-License-Identifier: AGPL-3.0-only

// What is known about a work: its record, its copies, and what the registries have said about it.

import type { AccessLevel, LedgerEvent, SourceId } from "@keraia/schema";
import type { CheckState, CheckView, IntegrityState, SourceLine, SourceSummary } from "../contract/index.ts";
import { displayText } from "../text.ts";
import type { Ask } from "./ask.ts";
import type { SnapshotFact } from "./facts.ts";

type CheckEvent = LedgerEvent<"check.recorded">;

const AUTHORS = 10;
const LONGEST_NAME = 500;
const RANK: readonly AccessLevel[] = ["metadata", "abstract", "full_text"];
const reasonOf = ({ data }: CheckEvent) => ("reason" in data ? data.reason : undefined);

/** What a record says about a work. It comes from a registry, a file or a page, so nothing about its shape is certain. */
export function recordOf(source: SourceId, csl: string): Pick<SourceLine, "title" | "authors" | "moreAuthors" | "year"> {
  let record: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(csl);
    if (typeof parsed === "object" && parsed !== null) record = parsed as Record<string, unknown>;
  } catch { /* The ID of the work stands in for its title. */ }
  const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
  const title = text(record["title"]);
  const authors = (Array.isArray(record["author"]) ? record["author"] : []).flatMap((author: unknown) => {
    const name = (typeof author === "object" && author !== null ? author : {}) as Record<string, unknown>;
    const full = text(name["literal"]) || [text(name["given"]), text(name["non-dropping-particle"]), text(name["family"])].filter((part) => part !== "").join(" ");
    return full === "" ? [] : [displayText(full.slice(0, LONGEST_NAME))];
  });
  const issued = record["issued"] as { "date-parts"?: unknown } | undefined;
  const parts = Array.isArray(issued?.["date-parts"]) ? (issued["date-parts"] as unknown[])[0] : undefined;
  const year = Number(Array.isArray(parts) ? parts[0] : NaN);
  return { title: displayText(title === "" ? source : title.slice(0, 10 * LONGEST_NAME)), authors: authors.slice(0, AUTHORS), moreAuthors: authors.length > AUTHORS, ...(Number.isInteger(year) && year > 0 && year < 10_000 && { year }) };
}

/** A page of the web has no registry behind it: other checks, and nothing to say about a retraction. */
export const isWeb = (source: SourceId): boolean => source.startsWith("url:");

/** Everything known about works at one position. */
export class Works {
  readonly #ask: Ask;
  constructor(ask: Ask) { this.#ask = ask; }

  /** The copies of a work and of everything that was merged into it. */
  snapshots(source: SourceId): SnapshotFact[] { return this.aliases(source).flatMap((id) => this.#ask.look.facts.snapshots.get(id) ?? []); }

  /** The IDs under which the ledger has the work, its own first. */
  aliases(source: SourceId): SourceId[] {
    const { look } = this.#ask;
    return [source, ...[...look.kernel.merged.keys()].filter((from) => from !== source && look.canonical(from) === source)];
  }

  /** The results of a check about any copy or ID of the work. */
  checks(source: SourceId): CheckEvent[] {
    return this.aliases(source).flatMap((id) => this.#ask.look.kernel.checks.get(id) ?? []).filter(({ actor }) => actor.kind === "kernel").toSorted((a, b) => a.seq - b.seq);
  }

  /** The result that counts: the last one, but a retraction stays until a registry says that it was reversed. */
  result(source: SourceId, code: "D-ID" | "D-RETRACT" | "D-WEB-ID"): CheckEvent | undefined {
    let last: CheckEvent | undefined;
    for (const event of this.#ask.look.kernel.checks.get(source) ?? []) {
      if (event.data.code !== code || event.actor.kind !== "kernel") continue;
      if (last && retracted(last) && !retracted(event) && !("reinstated" in event.data)) continue;
      last = event;
    }
    return last;
  }

  identity(source: SourceId): CheckState {
    const result = this.result(source, isWeb(source) ? "D-WEB-ID" : "D-ID");
    const reason = result && reasonOf(result);
    return result ? { state: result.data.verdict, ...(reason && { reason }) } : { state: "pending" };
  }

  /**
   * "Clean" is what registries have said, never what nobody has said: one of them has answered, and about every ID the work
   * has now. An ID that a merge added later was not asked for, so then nobody knows again (READ-04).
   */
  integrity(source: SourceId): IntegrityState {
    const result = this.result(source, "D-RETRACT");
    if (!result) return { state: "unknown", registries: [] };
    const reason = reasonOf(result);
    const registries = [...new Set((result.data.responses ?? []).flatMap((response) => (response.fetch.outcome === "undetermined" ? [] : [response.registry])))].sort();
    const known = { checkedAt: result.ts, registries, ...(reason && { reason }) };
    if (retracted(result)) return { state: reason as "retracted" | "withdrawn", ...known };
    const covers = (this.#ask.look.facts.renamed.get(source) ?? -1) < result.seq;
    if (result.data.verdict !== "pass" || !covers || registries.length === 0) return { state: "unknown", ...known };
    return { state: result.data.flags.includes("concern") ? "concern" : result.data.flags.includes("correction") ? "correction" : "clean", ...known };
  }

  /** The copy a reader would open: the most complete one, of those the latest. */
  best(source: SourceId): LedgerEvent<"snapshot.stored"> | undefined {
    return this.snapshots(source).map(({ stored }) => stored).toSorted((a, b) => RANK.indexOf(b.data.access) - RANK.indexOf(a.data.access) || b.seq - a.seq)[0];
  }

  /** `read` is the copy that is meant, and `more` joins the line. */
  line<T extends object>(source: SourceId, read = this.best(source), more = {} as T): SourceLine & T {
    const { look, draft } = this.#ask;
    const known = {
      access: read?.data.access ?? ("metadata" as const), ...(read && { readAs: read.data.readAs, readVersion: read.data.readVersion }),
      identity: this.identity(source), integrity: this.integrity(source), web: isWeb(source), ...more,
    };
    const csl = look.facts.sources.get(source)?.data.csl;
    return csl ? draft.fill([csl], (text) => ({ source, ...recordOf(source, text), ...known }), () => ({ source, ...recordOf(source, ""), ...known })) : { source, ...recordOf(source, ""), ...known };
  }

  summary<T extends object>(source: SourceId, citedBy: number, more = {} as T): SourceSummary & T {
    const best = this.best(source);
    const bibkey = this.#ask.look.kernel.bibkeys.get(source);
    return this.line(source, best, { license: best?.data.license.spdx ?? null, redistributable: best?.data.redistributable ?? false, ...(bibkey !== undefined && { bibkey }), citedBy, ...more });
  }
}

const retracted = (event: CheckEvent): boolean => event.data.code === "D-RETRACT" && ["retracted", "withdrawn"].includes(reasonOf(event) ?? "");

export function checkView({ ts, data }: CheckEvent, more: Pick<CheckView, "counts" | "others"> = {}): CheckView {
  return { check: data.check, code: data.code, verdict: data.verdict, ...("reason" in data && { reason: data.reason }), flags: data.flags, ...("source" in data.target && { source: data.target.source }), at: ts, ...more };
}

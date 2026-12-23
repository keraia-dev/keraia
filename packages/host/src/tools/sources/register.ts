// SPDX-License-Identifier: AGPL-3.0-only

// Which source a candidate is, and how it gets into the ledger. Two sessions may ask for the same work at the same
// time, so everything is decided again at the head: one work is one source, and an ID belongs to one living source.

import { KERNEL_ACTOR, jcs, newUlid } from "@keraia/kernel/core";
import { type Answer, type Answers, CSL_TYPE, type CheckDraft, type CslItem, IDENTITY_ALGORITHM, type Question, RETRACTION_ALGORITHM, type SourceDescription, VERSION_ALGORITHM, claimedWork, cslItem, cslOf, deriveRetraction, deriveSource, deriveSourceChecks, draftCheck, readAnswer } from "@keraia/kernel/registry";
import type { BlobRef, CheckReason, EventData, LedgerEvent, SourceId } from "@keraia/schema";
import { type RegistryClient, settle } from "@keraia/sources";
import type { Blobs, HostPorts, Transaction } from "../../ports.ts";
import { type Registries, unlessAborted } from "./registries.ts";
import { type SourceCheck, checkOf, ofProject, sourceOf, sourcesState } from "./state.ts";

export type Facts = EventData<"source.registered">;

/** What may be registered: the facts and what the registries say about them. */
export interface Described {
  /** When the registries said it, by the wall clock. */
  readonly at: number;
  readonly facts: Facts;
  /** The other names under which the registries were asked about a retraction. */
  readonly asked: readonly SourceId[];
  readonly checks: readonly CheckDraft[];
}
export type Description = { known: Described } | { unknown: CheckReason; /** Not everybody who was asked has answered. */ silent: boolean; checks: readonly CheckDraft[] };

/** A result that says something about the registries of that moment and not about the work. */
const TECHNICAL: ReadonlySet<CheckReason> = new Set<CheckReason>(["registry_unavailable", "timeout", "offline"]);
/** So long the registries are believed. The same as in the cache of answers: a paper may be retracted or published since. */
const FRESH_MS = 30 * 24 * 3_600_000;
export const isOutdated = (check: SourceCheck | undefined, now: number): boolean => check === undefined || check.partial === true || isTechnical(check) || now - Date.parse(check.at) > FRESH_MS;
export const isTechnical = (check: { verdict: string; reason?: CheckReason | undefined } | undefined): boolean => check?.verdict === "inconclusive" && check.reason !== undefined && TECHNICAL.has(check.reason);

/** What an ID alone says of a work, or nothing if a registry has to be asked for its record. */
export function cslOfId(id: SourceId): CslItem | undefined {
  if (id.startsWith("doi:")) return { type: "document", DOI: id.slice(4) };
  if (id.startsWith("arxiv:")) return { type: "article", archive: "arXiv", archive_location: id.slice(6) };
  if (id.startsWith("acl:")) return { type: "document", DOI: aclDoi(id.slice(4)) };
  return undefined;
}

/** The Anthology registered DOIs under two prefixes: that of its old publisher for the papers of up to 2015. */
function aclDoi(id: string): string {
  const [, year] = /^[a-z](\d{2})-/i.exec(id) ?? [];
  return `10.${year !== undefined && (Number(year) <= 15 || Number(year) > 50) ? 3115 : 18653}/v1/${id.toLowerCase()}`;
}

/** The record with which a search found this candidate, from the answers the ledger has. */
export async function recordedCsl(blobs: Pick<Blobs, "read">, traces: Iterable<EventData<"search.performed">>, id: SourceId): Promise<CslItem | undefined> {
  for (const { results, responses } of traces) {
    if (!results.some(({ ids }) => ids.includes(id))) continue;
    for (const response of responses) {
      if (response.fetch.outcome !== "ok" || !response.fetch.body) continue;
      const answer: Answer | undefined = readAnswer(response, await blobs.read(response.fetch.body).catch(() => undefined));
      const work = answer?.works.find(({ ids }) => ids.includes(id));
      if (work) return cslOf(work);
    }
  }
  return undefined;
}

export async function describe(ports: Pick<HostPorts, "blobs" | "clock">, registries: Registries, candidate: { id: SourceId; csl: CslItem }, via: Facts["via"], signal: AbortSignal): Promise<Description> {
  const [found] = await unlessAborted(signal, settle(registries.client(), [(answers) => deriveSource(candidate.csl, answers)])) as [SourceDescription];
  const isUnknown = found.id === undefined || found.csl === undefined;
  // Nobody could be asked about a retraction, because the registry that knows the ID is silent. That is the reason, and not that there is no ID.
  const retraction = isUnknown && isTechnical(found.identity) ? { ...found.retraction, verdict: "inconclusive" as const, reason: found.identity.reason! } : found.retraction;
  const checks = draftsOf({ ...found, retraction });
  if (found.id === undefined || found.csl === undefined) return { unknown: found.identity.reason ?? "not_found", silent: isTechnical(found.identity) || found.open.length > 0, checks };
  const { id, csl, cslOrigin = "registry", responses } = found;
  const aliases = [...new Set([...found.aliases, candidate.id])].filter((alias) => alias !== id);
  return { known: { at: ports.clock.now(), facts: { source: id, aliases, csl: await storeCsl(ports.blobs, csl, cslOrigin === "doi-negotiation" ? responses : []), cslOrigin, versions: found.versions, via, responses }, asked: found.aliases, checks } };
}

/** As received, if the agency sent it (EVENTS.md); a record that was put together here is stored as JCS. */
async function storeCsl(blobs: Blobs, csl: CslItem, responses: Facts["responses"]): Promise<BlobRef> {
  for (const response of responses) {
    const record = response.fetch;
    if (response.registry !== "doi.org" || record.accept !== CSL_TYPE || record.outcome !== "ok" || !record.body) continue;
    const text = new TextDecoder().decode(await blobs.read(record.body));
    if (jcs(cslItem(JSON.parse(text))) === jcs(csl)) return record.body;
  }
  return blobs.store(jcs(csl), { class: "public" });
}

export interface Registered {
  readonly id: SourceId;
  /** Sources that turned out to be this work and go by its ID from now on. */
  readonly merged: readonly SourceId[];
  /** Its results are on record as they were described. Else `renew` is next. */
  readonly isNew: boolean;
  /** What the ledger says of it from now on. */
  readonly facts: Facts;
}

/**
 * Records the source, or finds the one that is there. The verifiers derive every result from the record that is in the
 * ledger before it. So a record that has changed at its registry gets there first, or its results do not get there at all.
 */
export function register(tx: Transaction, { at, facts, asked, checks }: Described): Registered {
  const state = tx.of(sourcesState);
  const living = (id: SourceId) => sourceOf(state, id)?.id;
  // The ID it would get may be that of a living source, or another form of the work that this source lists.
  const known = living(facts.source);
  const id = known ?? facts.source;
  // A source that goes by one of the other IDs is this work under another name. An ID that is only listed by a source stays there.
  const former = [...new Set(facts.aliases.filter((alias) => alias !== id && living(alias) === alias))];
  const names = new Set([...facts.aliases, ...former.flatMap((one) => state.sources.get(one)!.facts.aliases)]);
  const aliases = [...names].filter((alias) => { const owner = living(alias); return alias !== id && (owner === undefined || former.includes(owner)); });
  const old = known === undefined ? undefined : state.sources.get(known)!.facts;
  const more = aliases.filter((alias) => !old?.aliases.includes(alias));
  const isSame = old?.csl.sha256 === facts.csl.sha256;
  // Nothing is replaced by a record that nobody has confirmed because a registry was silent.
  const isRenewed = old !== undefined && id === facts.source && !isSame && !isTechnical(checks.find(({ code }) => code === "D-ID"));
  const now: Facts = old === undefined ? { ...facts, aliases } : { ...(isRenewed ? { ...facts, via: old.via } : old), aliases: [...old.aliases, ...more] };
  if (old === undefined || isRenewed || more.length > 0) tx.append(ofProject({ type: "source.registered", actor: KERNEL_ACTOR, data: now }));
  for (const from of former) {
    tx.append(ofProject({ type: "source.merged", actor: KERNEL_ACTOR, data: { from, into: id, reason: facts.versions?.published === id && facts.versions.preprints.includes(from) ? "published_version" : "duplicate", responses: facts.responses } }));
  }
  // A name that was asked about may be that of another work, and so none of this one.
  const isNew = old === undefined && jcs(aliases) === jcs(asked);
  // What was derived for another ID says nothing about this one, and for a retraction every name counts that the ledger has.
  if (id === facts.source && (old === undefined || isSame || isRenewed)) recordNews(tx, id, isNew ? checks : checks.filter(({ code }) => code !== "D-RETRACT"), at, isRenewed);
  return { id, merged: former, isNew, facts: now };
}

type Results = Pick<SourceDescription, "identity" | "retraction" | "version">;
const draftsOf = ({ identity, retraction, version }: Results): CheckDraft[] =>
  [draftCheck("D-ID", IDENTITY_ALGORITHM, identity), draftCheck("D-RETRACT", RETRACTION_ALGORITHM, retraction), draftCheck("D-VERSION", VERSION_ALGORITHM, version)];

type Work = Pick<Facts, "aliases"> & { readonly id: SourceId; readonly csl: CslItem | undefined };
type Derive = (work: Work, answers: Answers) => { open: Question[]; checks: CheckDraft[] };
const onlyRetraction: Derive = ({ id, aliases, csl }, answers) => {
  const status = deriveRetraction(id, aliases, answers, csl && claimedWork(csl));
  return { open: status.open, checks: [draftCheck("D-RETRACT", RETRACTION_ALGORITHM, status)] };
};
const everything: Derive = ({ csl, ...work }, answers) => {
  const { open, ...results } = deriveSourceChecks({ ...work, csl: csl! }, answers);
  return { open, checks: draftsOf(results) };
};

/**
 * Asks about a work as the verifiers derive it later: with the record and with all names that the ledger has of it.
 * `record` gets the results only if it still has these, and else everything is asked once more.
 */
async function askAgain(ports: Pick<HostPorts, "journal" | "blobs">, client: RegistryClient, source: SourceId, signal: AbortSignal, derive: Derive, record: (tx: Transaction, source: SourceId, checks: readonly CheckDraft[]) => void): Promise<readonly LedgerEvent[]> {
  for (;;) {
    const found = ports.journal.read((state) => sourceOf(state.of(sourcesState), source));
    const [id, facts] = [found?.id ?? source, found?.source.facts];
    const csl = facts ? cslItem(JSON.parse(new TextDecoder().decode(await ports.blobs.read(facts.csl)))) : cslOfId(id);
    signal.throwIfAborted();
    const [result] = await unlessAborted(signal, settle(client, [(answers) => derive({ id, aliases: facts?.aliases ?? [], csl }, answers)]));
    const { value: isDone, events } = await ports.journal.record((tx) => {
      if (sourceOf(tx.of(sourcesState), source)?.source.facts !== facts) return false;
      record(tx, id, result!.checks);
      return true;
    });
    if (isDone) return events;
  }
}

/** Whether the work was retracted, on record whatever the answer is. */
export const askRetraction = (ports: Pick<HostPorts, "journal" | "blobs">, client: RegistryClient, source: SourceId, signal: AbortSignal): Promise<readonly LedgerEvent[]> =>
  askAgain(ports, client, source, signal, onlyRetraction, recordChecks);

/**
 * For a work the ledger knew before: whether it was retracted, if the last result is old or does not cover all names, and
 * `all` results if its registries do not know it any more. Most of the answers are in the cache by now.
 */
export async function renew(ports: Pick<HostPorts, "journal" | "blobs" | "clock">, registries: Registries, source: SourceId, signal: AbortSignal, all = false): Promise<void> {
  if (!all && ports.journal.read((state) => !isOutdated(checkOf(state.of(sourcesState), source, "D-RETRACT"), ports.clock.now()))) return;
  await askAgain(ports, registries.client(), source, signal, all ? everything : onlyRetraction, (tx, id, checks) => { recordNews(tx, id, checks, ports.clock.now()); });
}

/** Results that say more than those on record, which are old in any case if they are about another record. */
function recordNews(tx: Transaction, source: SourceId, checks: readonly CheckDraft[], at: number, isRenewed = false): void {
  const state = tx.of(sourcesState);
  recordChecks(tx, source, checks.filter((check) => {
    const last = checkOf(state, source, check.code);
    if (!isRenewed && !isOutdated(last, at)) return false;
    if (!last || !isTechnical(check)) return true;
    // Silence takes back that a work was not retracted a month ago. It takes back no finding and no identity, and is said once.
    return isTechnical(last) ? !("reason" in check && last.reason === check.reason) : check.code === "D-RETRACT" && last.verdict === "pass";
  }));
}

export function recordChecks(tx: Transaction, source: SourceId, checks: readonly CheckDraft[]): void {
  for (const draft of checks) tx.append(ofProject({ type: "check.recorded", actor: KERNEL_ACTOR, data: { check: newUlid(tx.kernel.runtime), target: { source }, ...draft } }));
}

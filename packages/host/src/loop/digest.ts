// SPDX-License-Identifier: AGPL-3.0-only

// The first message of an epoch: where the work stands, made by the kernel from the ledger and by no model. A pure
// function of the state it is given, so everybody who replays the ledger gets the same text (RUN-17). Where a list is cut
// it says so. What waits for the generator is not in it: that follows, once.

import type { DocumentState, DocumentView } from "@keraia/kernel/document";
import type { EventData, Handle, Slug, SourceId } from "@keraia/schema";
import { type KnownClaim, knownClaims } from "./knowledge.ts";
import { type Input, type SessionRecord, type SessionsState, lineageOf, planInForce } from "./state.ts";

const FRAGMENTS = 60;
const SOURCES = 200;
const MESSAGES = 3;

type PlanContent = Pick<EventData<"plan.recorded">, "question" | "scope" | "outline">;

export interface DigestInput {
  readonly sessions: SessionsState;
  /** The history the digest is about. For a session that is only now being recorded a view of its own makes it. */
  readonly view: DocumentView;
  /** The session whose messages are repeated. */
  readonly record: SessionRecord;
  readonly read: (blob: Input["text"]) => string;
  /** A plan that the same command confirms. */
  readonly plan?: PlanContent;
}

export const hasChecker = (record: SessionRecord): boolean => record.started !== undefined && record.started.roles.checker.method !== "none";

export function digestOf({ sessions, view, record, read, plan }: DigestInput): string {
  const inForce = plan ?? planInForce(sessions, record.id)?.data;
  const claims = knownClaims(view, hasChecker(record));
  return [
    "Summary by the kernel. It takes the place of the conversation so far; its handles stay valid.",
    planText(inForce),
    documentText(claims, inForce?.outline ?? []),
    openText(claims),
    sourcesText(view),
    fragmentsText(view),
    messagesText(sessions, record, read),
  ].filter((part) => part !== "").join("\n\n");
}

export function planText(plan: PlanContent | undefined): string {
  if (!plan) return "# Plan\nNo plan is confirmed yet. Propose one with propose_plan before you write.";
  const { question, scope, outline } = plan;
  const years = scope.yearFrom === undefined && scope.yearTo === undefined ? [] : [`Years: ${scope.yearFrom ?? "any"} to ${scope.yearTo ?? "now"}`];
  return [
    "# Plan, confirmed", `Question: ${question}`, `Registries: ${scope.registries.join(", ") || "all"}`, ...years,
    ...(scope.include.length > 0 ? [`Include: ${scope.include.join("; ")}`] : []), ...(scope.exclude.length > 0 ? [`Exclude: ${scope.exclude.join("; ")}`] : []),
    "Sections:", ...outline.map(({ section, title }) => `- ${section}: ${title}`),
  ].join("\n");
}

function documentText(claims: readonly KnownClaim[], outline: readonly { section: Slug }[]): string {
  const sections = [...new Set([...outline.map(({ section }) => section), ...claims.map(({ section }) => section)])];
  const lines = sections.flatMap((section) => {
    const own = claims.filter((claim) => claim.section === section);
    return [`## ${section}${own.length === 0 ? ": not written" : ""}`, ...own.map(({ handle, kind, state, open, isPending }) => {
      const standing = state !== "active" ? state : open !== undefined ? "needs work" : isPending ? "being checked" : "settled";
      return `- ${handle} ${kind}, ${standing}`;
    })];
  });
  return ["# Document", ...lines].join("\n");
}

const openText = (claims: readonly KnownClaim[]): string => {
  const open = claims.filter(({ open }) => open !== undefined);
  return open.length === 0 ? "" : ["# Needs work", ...open.map(({ handle, open }) => `- ${handle}: ${open}`)].join("\n");
};

/** Handles of one kind that this history has been given, the newest first. */
function given<K extends "work" | "web" | "fragment">(view: DocumentView, ...kinds: K[]) {
  const found: { handle: Handle; target: Extract<DocumentState["handles"] extends Map<Handle, { target: infer T }> ? T : never, { kind: K }>; seq: number }[] = [];
  for (const [handle, { target, issued }] of view.state.handles) {
    if (!(kinds as string[]).includes(target.kind)) continue;
    const seen = issued.filter((issue) => view.has(issue)).at(-1);
    if (seen) found.push({ handle, target: target as (typeof found)[number]["target"], seq: seen.seq });
  }
  return found.sort((a, b) => b.seq - a.seq);
}

const cut = (left: number, how: string): string[] => (left > 0 ? [`(${left} older ones are not listed; ${how})`] : []);

function sourcesText(view: DocumentView): string {
  const access = new Map<SourceId, string>();
  for (const { source, access: level } of view.state.snapshots.values()) access.set(view.canonical(source), level);
  const all = given(view, "work", "web");
  if (all.length === 0) return "";
  const lines = all.slice(0, SOURCES).map(({ handle, target }) => {
    if (target.kind === "web") return `- ${handle} web page ${target.url}`;
    const id = view.canonical(target.id);
    const { csl, authors } = view.source(id);
    const year = (csl["issued"] as { "date-parts"?: number[][] } | undefined)?.["date-parts"]?.[0]?.[0];
    const title = typeof csl["title"] === "string" ? csl["title"].replace(/\s+/g, " ") : id;
    const level = access.get(id);
    return `- ${handle} ${[authors[0] ?? "", year ?? "", title].filter((part) => part !== "").join(", ")} (${level ? `read: ${level.replace("_", " ")}` : "not read"})`;
  });
  return ["# Sources", ...lines, ...cut(all.length - SOURCES, "search again")].join("\n");
}

function fragmentsText(view: DocumentView): string {
  const all = given(view, "fragment");
  if (all.length === 0) return "";
  const works = new Map(given(view, "work", "web").map(({ handle, target }) => [view.canonical(target.id), handle]));
  const lines = all.slice(0, FRAGMENTS).map(({ handle, target }) => {
    const fragment = view.fragment(target.fragment);
    const work = fragment && works.get(fragment.source);
    return `- ${handle}${work ? ` of ${work}` : ""}${fragment?.record.page ? `, page ${fragment.record.page}` : ""}${fragment?.record.section ? `, ${fragment.record.section.kind.replace("_", " ")}` : ""}`;
  });
  return ["# Fragments you were shown, newest first. Their text is not repeated: use find or read.", ...lines, ...cut(all.length - FRAGMENTS, "use find")].join("\n");
}

function messagesText(sessions: SessionsState, record: SessionRecord, read: DigestInput["read"]): string {
  const messages: string[] = [];
  let refused = 0;
  for (const { record: { steps }, until } of lineageOf(sessions, record.id).toReversed()) {
    for (const { answer, inputs } of steps) {
      if (!answer || answer.seq > until) continue;
      const own = inputs.filter(({ origin }) => origin === "user");
      if (answer.stop === "refusal") refused = Math.max(refused, ...own.map(({ seq }) => seq));
      else messages.push(...own.map(({ text }) => read(text)));
    }
  }
  const last = messages.slice(-MESSAGES);
  return [
    ...(last.length > 0 ? ["# Last messages of the person", ...last.map((text) => `<message>\n${text}\n</message>`)] : []),
    ...(refused > 0 ? [`The provider refused to answer the message recorded as event ${refused}. It is not repeated here.`] : []),
  ].join("\n");
}

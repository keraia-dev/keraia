// SPDX-License-Identifier: AGPL-3.0-only

// What the ledger says about out/: which build belongs there, and every content that Keraia has ever written there.

import type { Projection } from "@keraia/kernel/core";
import type { BlobRef, LedgerEvent, Sha256, Slug, SourceId, Ulid } from "@keraia/schema";
import type { State } from "../ports/index.ts";

export type Built = LedgerEvent<"document.built">;

export const REPORT = "build-report.json";
export const PDF = "review.pdf";
/** The paths a build writes besides its report. A ledger can come from somebody else and name any other. */
const OWN_PATH = /^(?:sections\/)?[a-z0-9-]+\.(?:tex|bib|sty|pdf)$/;
const SECTION = /^sections\/(.+)\.tex$/;

export interface DocumentBuilds {
  /** The session at the head of the active branch (EVENTS.md, "Sessions and branches"). */
  head: Ulid;
  /** The build whose files belong into `out/`. */
  last?: Built;
  /** By path, the hashes of everything that was ever built there. A crash may have left any of it, and the blobs still have it. */
  known: Map<string, Set<Sha256>>;
}
interface BuildState {
  documents: Map<Slug, DocumentBuilds>;
  builds: Map<Ulid, Built>;
  /** Works that were found to be the same as another one, and where the ledger says so. */
  merges: { seq: number; from: SourceId }[];
}

const builds: Projection<BuildState> = {
  init: () => ({ documents: new Map(), builds: new Map(), merges: [] }),
  on: {
    "session.started": ({ documents }, { session, data }) => {
      if (!session) return;
      const known = documents.get(data.document);
      // A branch has a `session.branched` before and continues nothing: it is active only when a person says so.
      if (!known) documents.set(data.document, { head: session, known: new Map() });
      else if (data.continues?.session === known.head) known.head = session;
    },
    "document.branch_selected": ({ documents }, { data }) => {
      const document = documents.get(data.document);
      if (document) document.head = data.branch;
    },
    "source.merged": ({ merges }, { seq, data }) => { merges.push({ seq, from: data.from }); },
    "document.built": (state, event) => {
      state.builds.set(event.data.build, event);
      const document = state.documents.get(event.data.document);
      if (!document) return;
      for (const { path, content } of contentsOf(event)) document.known.set(path, (document.known.get(path) ?? new Set()).add(content.sha256));
      // The gate builds what a person may sign later. Until then nothing of it is written.
      if (event.data.profile === "draft") document.last = event;
    },
    "release.signed": ({ documents, builds }, { data }) => {
      const [document, signed] = [documents.get(data.document), builds.get(data.build)];
      if (document && signed?.data.document === data.document) document.last = signed;
    },
  },
};

export const buildsOf = (state: State, document: Slug): Readonly<DocumentBuilds> | undefined => state.of(builds).documents.get(document);
export const findBuild = (state: State, build: Ulid): Built | undefined => state.of(builds).builds.get(build);
/** For each document the build whose files belong into `out/`. */
export const lastBuilds = (state: State): Built[] => [...state.of(builds).documents.values()].flatMap(({ last }) => last ?? []);
export const mergedSince = (state: State, seq: number): SourceId[] => state.of(builds).merges.filter((merge) => merge.seq > seq).map(({ from }) => from);

/** Everything a build writes, the report last. */
export function contentsOf({ data }: Built): { path: string; content: BlobRef }[] {
  return [...data.files.filter(({ path }) => OWN_PATH.test(path)), { path: REPORT, content: data.report }];
}

/** What takes the place of a section that is no longer in the document: a manuscript may still have an `\input` of it. */
export function placeholder(path: string): string | undefined {
  const slug = SECTION.exec(path)?.[1];
  return slug === undefined ? undefined : `% Section ${slug} is not in the document any more. This file is here so that an \\input of it goes on working.\n`;
}

// SPDX-License-Identifier: AGPL-3.0-only

// What the ledger says about releases: the runs of each gate, the build that was judged last, the signature and the bundle.

import { type Projection, hashJson } from "@keraia/kernel/core";
import type { LedgerEvent, Sha256, Slug, SourceId, Ulid } from "@keraia/schema";

export interface ReleaseRecord {
  readonly id: Ulid;
  readonly document: Slug;
  /** Position of the first run of its gate. */
  readonly since: number;
  /** The run of the gate that began last. */
  started: LedgerEvent<"release.started">;
  /** The run that came to its end last. */
  gate?: {
    readonly started: LedgerEvent<"release.started">;
    readonly gated: LedgerEvent<"release.gated">;
    /** The build that was judged. Absent if the ledger comes from somebody who has left it out. */
    readonly built?: LedgerEvent<"document.built">;
  };
  readonly samples: LedgerEvent<"release.sampled">[];
  signed?: LedgerEvent<"release.signed">;
  /** The last one that was written for it. */
  bundle?: LedgerEvent<"bundle.exported">;
}

export interface ReleasesState {
  readonly releases: Map<Ulid, ReleaseRecord>;
  /** Of each document the release whose gate began last. */
  readonly last: Map<Slug, Ulid>;
  /** Builds for a release that no gate has judged yet. */
  readonly builds: Map<Ulid, LedgerEvent<"document.built">>;
  /** Where each session began. */
  readonly began: Map<Ulid, number>;
  /** The auditor that the settings name for new sessions, and since when. */
  auditor: { readonly is: Sha256 | undefined; readonly seq: number };
  /** Where another branch of a document was chosen last. */
  readonly selected: Map<Slug, number>;
  /** The record by which a work is cited, and where it was given last. Other names of the work leave it as it is. */
  readonly records: Map<SourceId, { readonly csl: Sha256; readonly seq: number }>;
  /** Works that go by another ID, and since when. */
  readonly merged: Map<SourceId, number>;
  /** What people have said about a plan or an obligation, by the hash with which a statement names it. */
  readonly settled: Map<Sha256, LedgerEvent<"human.decided">>;
}

export const releasesState: Projection<ReleasesState> = {
  init: () => ({ releases: new Map(), last: new Map(), builds: new Map(), began: new Map(), auditor: { is: undefined, seq: -1 }, selected: new Map(), records: new Map(), merged: new Map(), settled: new Map() }),
  on: {
    "release.started": ({ releases, last }, event) => {
      const { release: id, document } = event.data;
      const known = releases.get(id);
      if (known) known.started = event;
      else releases.set(id, { id, document, since: event.seq, started: event, samples: [] });
      last.set(document, id);
    },
    "document.built": ({ builds }, event) => { if (event.data.profile === "release") builds.set(event.data.build, event); },
    "release.sampled": ({ releases }, event) => { releases.get(event.data.release)?.samples.push(event); },
    "release.gated": ({ releases, builds }, gated) => {
      const release = releases.get(gated.data.release);
      const built = builds.get(gated.data.build);
      if (release) release.gate = { started: release.started, gated, ...(built && { built }) };
      // Only the last build of a run is judged.
      for (const [id, { data }] of builds) if (data.document === gated.data.document) builds.delete(id);
    },
    "release.signed": ({ releases }, event) => { const release = releases.get(event.data.release); if (release) release.signed = event; },
    "bundle.exported": ({ releases }, event) => { const release = event.data.release === undefined ? undefined : releases.get(event.data.release); if (release) release.bundle = event; },
    "session.started": ({ began }, { seq, session }) => { if (session) began.set(session, seq); },
    "config.recorded": (state, { seq, data: { config: { roles, models } } }) => {
      const is = hashJson([roles.auditor, models[roles.auditor] ?? null]);
      if (is !== state.auditor.is) state.auditor = { is, seq };
    },
    "document.branch_selected": ({ selected }, { seq, data }) => { selected.set(data.document, seq); },
    "source.registered": ({ records }, { seq, data: { source, csl } }) => { if (records.get(source)?.csl !== csl.sha256) records.set(source, { csl: csl.sha256, seq }); },
    "source.merged": ({ merged }, { seq, data }) => { merged.set(data.from, seq); },
    "human.decided": ({ settled }, event) => { if (event.data.decision === "sign_plan" || event.data.decision === "acknowledge") settled.set(event.hash, event); },
  },
};

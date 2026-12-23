// SPDX-License-Identifier: AGPL-3.0-only

// What the ledger knows about the files of `work/`: every version that was kept, and who made it.

import type { BlobRef, EventType, LedgerEvent, Ulid, WorkChange } from "@keraia/schema";
import type { Projection } from "../core/index.ts";

export interface WorkVersion {
  seq: number;
  at: string;
  /** `null`: the file was deleted. */
  blob: BlobRef | null;
  /** `interrupted_run`: found after a command whose end nobody saw, perhaps made by it. `unknown`: changed outside the tools. */
  by: "ws_write" | "ws_edit" | "restore" | "shell" | "interrupted_run" | "unknown";
  run?: Ulid;
}

export interface WorkHistory {
  /** Oldest first. */
  files: Map<string, WorkVersion[]>;
  /** The last complete list of files, and what was written into it since. Together they say what `work/` should look like. */
  manifest?: BlobRef;
  written: { path: string; blob: BlobRef }[];
  /** The command that began and whose end no list shows. There is at most one, because a list comes before the next. */
  open?: { run: Ulid; session?: Ulid };
  /** The last event about `work/`. Whoever has compared files with an older state has to look again. */
  seq: number;
}

/** The version of a file that is in force, as far as the ledger knows. */
export const lastVersion = ({ files }: Readonly<WorkHistory>, path: string): WorkVersion | undefined => files.get(path)?.at(-1);

export const workHistory: Projection<WorkHistory> = {
  init: () => ({ files: new Map(), written: [], seq: -1 }),
  on: {
    "exec.started": (state, event) => {
      listed(state, event, event.data.before);
      state.open = { run: event.data.run, ...(event.session !== undefined && { session: event.session }) };
    },
    "exec.completed": (state, event) => {
      add(state, event, event.data.changed, { by: "shell", run: event.data.run });
      if (event.data.after) listed(state, event, event.data.after);
      else state.seq = event.seq;
    },
    "workspace.observed": (state, event) => {
      const { run, changes, manifest } = event.data;
      add(state, event, changes, run === undefined ? { by: "unknown" } : { by: "interrupted_run", run });
      listed(state, event, manifest);
    },
    "workspace.written": (state, event) => {
      const { path, before, blob, by } = event.data;
      add(state, event, [{ path, before, after: blob }], { by });
      state.written.push({ path, blob });
      state.seq = event.seq;
    },
  },
};

/** A complete list of the files is the end of the command before it, whether or not anybody saw that end. */
function listed(state: WorkHistory, { seq }: LedgerEvent, manifest: BlobRef): void {
  state.manifest = manifest;
  state.written = [];
  delete state.open;
  state.seq = seq;
}

function add(state: WorkHistory, { seq, ts }: LedgerEvent<EventType>, changes: readonly WorkChange[], author: Pick<WorkVersion, "by" | "run">): void {
  for (const { path, before, after } of changes) {
    let versions = state.files.get(path);
    if (!versions) state.files.set(path, versions = []);
    // Something the tools have replaced and nobody had recorded before. It is a version, too, or a person could not get it back.
    if (before && versions.at(-1)?.blob?.sha256 !== before.sha256) versions.push({ seq, at: ts, blob: before, by: "unknown" });
    versions.push({ seq, at: ts, blob: after, ...author });
  }
}

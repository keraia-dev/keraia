// SPDX-License-Identifier: AGPL-3.0-only

// WORK. The files of `work/` for the person: what is there, every version the ledger has, and a way back to each. The
// tools of the generator are packages/host/src/tools/work; this file creates them, because there is one `work/`.

import type { State } from "@keraia/host";
import { createWork } from "@keraia/host/work";
import { BlobError, sha256 } from "@keraia/kernel/core";
import { WorkError, type WorkFile, WorkFolder, type WorkVersion, assertPlainPath, lastVersion, workHistory } from "@keraia/kernel/workspace";
import type { BlobRef, Sha256 } from "@keraia/schema";
import { refuse } from "../codes.ts";
import type { WorkspaceFile } from "../contract/index.ts";
import { type CommandHandler, type CreateModule, type Plain, type Projected, cursorOf, parseCursor } from "../ports/index.ts";
import { WorkTree } from "./tree.ts";

/** The largest file that can be replaced, because what was there has to be kept. */
const KEPT_BYTES = 32 << 20;

const AUTHOR: Readonly<Record<WorkVersion["by"], NonNullable<WorkspaceFile["changedBy"]>>> = {
  ws_write: "agent_tool", ws_edit: "agent_tool", shell: "shell", restore: "human", interrupted_run: "unknown", unknown: "unknown",
};
const authorOf = (version: WorkVersion | undefined): Pick<WorkspaceFile, "changedBy" | "changedSeq"> => (version ? { changedBy: AUTHOR[version.by], changedSeq: version.seq } : {});

/** Only the form. Whether the ledger knows the path is another question. */
function assertForm(path: string): void {
  try {
    assertPlainPath(path);
  } catch {
    throw refuse("path_refused");
  }
}

/** `blob` is what the person wants back, `last` the version that the ledger knows as the present one. */
interface Version { blob: BlobRef; content: Uint8Array; sha256: Sha256; last: { blob: BlobRef; sha256: Sha256 } | undefined }

export const createWorkspace: CreateModule = (core) => {
  const { site, clock, history, blobs, steps } = core;
  const received = site.received && parseCursor(site.received.until)?.seq;
  const work = createWork(core, { root: site.root, ...(received !== undefined && { receivedUntil: received }) });
  const folder = new WorkFolder(site.root, { pass: (step) => steps.pass(step) });
  const tree = new WorkTree(folder, clock);

  /** The file as it is, for a command of the person. */
  const readNow = (path: string): WorkFile | undefined => {
    try {
      return folder.read(path, KEPT_BYTES);
    } catch (error) {
      if (!(error instanceof WorkError)) throw error;
      if (error.code === "too_large") throw refuse("payload_too_large", { limit: KEPT_BYTES });
      throw refuse("path_refused");
    }
  };
  const describe = (state: State, path: string): WorkspaceFile => {
    let now: WorkFile | undefined;
    try {
      now = folder.read(path, KEPT_BYTES);
    } catch {
      // Somebody has put something else there. What was recorded stays true.
    }
    return { path, kind: "file", ...(now && { bytes: now.bytes.length, sha256: now.sha256 }), ...authorOf(lastVersion(state.of(workHistory), path)) };
  };

  /** Not a projection: files change without an event. */
  const getWorkspace: Plain<"getWorkspace"> = {
    async answer() {
      const [{ files, truncated }, expected] = [await tree.list(), await work.expected()];
      return history.read((state) => {
        const known = state.of(workHistory);
        const authorNow = ({ path, sha256: hash }: { path: string; sha256?: Sha256 }) => {
          if (hash === undefined) return {};
          return expected.get(path) === hash ? authorOf(lastVersion(known, path)) : { changedBy: "unknown" as const };
        };
        return { files: files.map((file) => ({ ...file, ...authorNow(file) })), truncated, cursor: cursorOf(state.head) };
      });
    },
  };

  const getWorkspaceHistory: Projected<"getWorkspaceHistory"> = {
    read(state, { params: { path } }) {
      assertForm(path);
      const versions = state.of(workHistory).files.get(path);
      if (!versions) throw refuse("not_found");
      return { path, versions: versions.map(({ seq, at, blob, by, run }) => ({ seq, at, blob: blob && blob.sha256, by, ...(run !== undefined && { run }) })).reverse() };
    },
  };

  const restoreWorkspaceFile: CommandHandler<"restoreWorkspaceFile", Version> = {
    async prepare({ body: { path, blob: name } }) {
      assertForm(path);
      const [wanted, last] = history.read((state) => {
        const versions = state.of(workHistory).files.get(path) ?? [];
        return [versions.find(({ blob }) => blob?.sha256 === name)?.blob, versions.at(-1)?.blob];
      });
      if (!wanted) throw refuse("not_found");
      const content = await blobs.read(wanted).catch((error: unknown) => {
        throw error instanceof BlobError && error.code === "missing" ? refuse("blob_missing") : error;
      });
      const before = last && await blobs.read(last).catch(() => undefined);
      return { blob: wanted, content, sha256: sha256(content), last: last && before ? { blob: last, sha256: sha256(before) } : undefined };
    },
    decide(tx, { body: { path, expected }, actor }, { blob, content, sha256: wanted, last }) {
      const release = work.lock.tryTake();
      if (!release) throw refuse("workspace_busy");
      try {
        const now = readNow(path);
        if (now?.sha256 === wanted) return { changed: false, body: { file: describe(tx, path) } } as const;
        if ((now?.sha256 ?? null) !== expected) throw refuse("content_changed", now ? { sha256: now.sha256 } : {});
        const before = now ? (last?.sha256 === now.sha256 ? last.blob : tx.kernel.blobs.put(now.bytes, { class: "work" })) : null;
        tx.append({ type: "workspace.written", actor, doc: null, data: { path, before, blob, by: "restore" } });
        // Inside the decision, so that no command and no other request comes between the look and the write.
        folder.write(path, content, now);
        return undefined;
      } catch (error) {
        // Somebody was faster by a moment, or the way there leads through a link.
        throw error instanceof WorkError ? (error.code === "changed" ? refuse("content_changed", {}) : refuse("path_refused")) : error;
      } finally {
        release();
      }
    },
    answer: (_, state, { body: { path } }) => ({ file: describe(state, path) }),
  };

  return { routes: { getWorkspace, getWorkspaceHistory, restoreWorkspaceFile: { command: restoreWorkspaceFile } }, tools: work.tools, recovery: [work.recovery] };
};

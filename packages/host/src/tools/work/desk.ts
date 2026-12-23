// SPDX-License-Identifier: AGPL-3.0-only

// What the tools about `work/` share.

import { WorkError, type WorkFolder } from "@keraia/kernel/workspace";
import { type HostPorts, ToolDenied } from "../../ports.ts";
import type { WorkLock } from "./lock.ts";
import type { Versions } from "./versions.ts";

export type WorkPorts = Pick<HostPorts, "clock" | "random" | "steps" | "log" | "journal" | "blobs" | "live" | "life" | "shell">;

export interface WorkDesk {
  readonly ports: WorkPorts;
  readonly work: WorkFolder;
  readonly library: WorkFolder;
  readonly lock: WorkLock;
  readonly versions: Versions;
  /** Fires when the server leaves: whatever runs in `work/` ends. */
  readonly leaving: AbortSignal;
}

/** Runs `act` alone in `work/`, and ends it when the call or the server ends. */
export async function alone<T>({ lock, leaving }: WorkDesk, signal: AbortSignal, act: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const either = AbortSignal.any([signal, leaving]);
  const release = await lock.take(either);
  try {
    return await act(either);
  } finally {
    release();
  }
}

/** Why a file is out of reach, for the model. `folder` is how the project calls the place. */
export function refusalOf(error: unknown, folder: "work" | "library"): unknown {
  if (!(error instanceof WorkError)) return error;
  const name = `${folder}/${error.path}`;
  switch (error.code) {
    case "path": return new ToolDenied("path_forbidden", `${JSON.stringify(error.path)} is not a path inside ${folder}/. Give a relative path without empty, "." or ".." parts, for example "notes/draft.md". Links are not followed.`);
    case "spelling": return new ToolDenied("path_forbidden", `This folder does not tell the two spellings apart, and what is there is called ${JSON.stringify(name)}. Use exactly this name.`);
    case "not_a_file": return new ToolDenied("path_forbidden", `${JSON.stringify(name)} is no regular file that can be used: it is a folder, a link or something else, or its rights do not allow it.`);
    case "second_name": return new ToolDenied("path_forbidden", `${JSON.stringify(name)} is a hard link: the file has another name, perhaps outside of ${folder}/. Nothing was read or changed. Copy it under a new name first.`);
    case "too_large": return new ToolDenied("limit_reached", `${JSON.stringify(name)} is too large for this tool. Take the part you need with a shell command.`);
    case "changed": return new ToolDenied("content_changed", `${JSON.stringify(name)} was changed by somebody else at this moment. Read it again.`);
  }
}

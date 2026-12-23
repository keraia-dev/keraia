// SPDX-License-Identifier: AGPL-3.0-only

// WORK. The shell of packages/workers for this project. Python and the sandbox are looked for when somebody first needs a
// command, and the sandbox has to pass its self-test: until then, and if it fails, there is no shell (WORK-08).

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import type { FinishedRun, PreparedRun, ShellPort } from "@keraia/host";
import { MANIFEST_LIMITS, Shell, type ShellLimits, projectFolder, scanFolder, shellConfinement } from "@keraia/workers";
import type { Core, Site } from "../ports/index.ts";
import { type Look, lookHere } from "./sandbox.ts";

type SandboxFacts = Awaited<ReturnType<NonNullable<ShellPort["sandbox"]>>>;
export interface OpenShell {
  readonly facts: SandboxFacts;
  readonly shell: Pick<Shell, "prepare" | "endLeftovers" | "files">;
  close(): void;
}
/** Starts what a command needs, or says why there is no sandbox. */
export type StartShell = () => Promise<OpenShell | { readonly missing: string }>;

/** So long nobody looks again for a sandbox that was not there. */
const REST_MS = 60_000;

/** For whoever asks for a command without a sandbox. */
export class NoSandbox extends Error {
  override readonly name = "NoSandbox";
  readonly code = "sandbox_unavailable";
}

export function createShell({ site, clock, life, log }: Pick<Core, "site" | "clock" | "life" | "log">, start: StartShell = sandboxed(site)): ShellPort {
  let started: { at: number; result: ReturnType<StartShell> } | undefined;
  const opened = async (): Promise<OpenShell | undefined> => {
    const before = await started?.result;
    if (!started || (before && "missing" in before && clock.monotonic() - started.at >= REST_MS)) {
      // A look that breaks off, as on a machine without a free process, must not be the last one.
      started = { at: clock.monotonic(), result: start().catch(() => ({ missing: "does_not_start" })) };
      const found = await started.result;
      if ("missing" in found) log.write("warn", "sandbox_unavailable", { reason: found.missing });
      life.warn("sandbox_unavailable", "missing" in found);
    }
    const found = await started.result;
    return "missing" in found ? undefined : found;
  };
  const shell = async () => {
    const found = await opened();
    if (!found) throw new NoSandbox("there is no sandbox");
    return found.shell;
  };
  // After the stage `processes`, in which the last command ends and is recorded.
  life.onLeaving("commands", async () => {
    const found = await started?.result;
    if (found && "close" in found) found.close();
  });

  return {
    prepare: async (command): Promise<PreparedRun> => (await shell()).prepare(command) as Promise<PreparedRun & { start(): Promise<FinishedRun> }>,
    endLeftovers: async (run) => (await shell()).endLeftovers(run),
    sandbox: async () => (await opened())?.facts ?? { active: false, kind: "none" },
    // The shell knows whether a command runs. Before there is one, none can.
    async files() {
      const found = started && await opened();
      return found ? found.shell.files() : scanFolder(projectFolder(site.root, "work"), MANIFEST_LIMITS, () => started === undefined);
    },
  };
}

/** Folders of the settings that a command may read on top of `library/`. */
export const libraryFolders = ({ root, config }: Pick<Site, "root" | "config">): string[] =>
  config.sources.library.map((folder) => resolve(root, folder.replace(/^~(?=\/|$)/, homedir()))).filter((folder) => relative(join(root, "library"), folder) !== "" && existsSync(folder));

/** `look` is the one that everything this server starts shares. */
export const sandboxed = (site: Pick<Site, "root" | "config">, limits?: Partial<ShellLimits>, look: Look = lookHere): StartShell => async () => {
  const { python, ...found } = await look();
  if (!python || !found.sandbox) return { missing: found.sandbox ? "no_python" : found.missing };
  const { sandbox } = found;
  const library = libraryFolders(site);
  try {
    // A setting that would open the project or the home folder is refused here once, and not by every command.
    sandbox.profile(shellConfinement(site.root, library, python));
  } catch {
    // It stays open: the workers are in it.
    return { missing: "library_folder_refused" };
  }
  return {
    facts: { active: true, kind: sandbox.kind, version: sandbox.version }, shell: new Shell({ project: site.root, library, python, sandbox, ...(limits && { limits }) }), close: () => sandbox.close(),
  };
};

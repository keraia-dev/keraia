// SPDX-License-Identifier: AGPL-3.0-only

import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { KERNEL_ACTOR, Ledger, type Runtime, ensureDirectory, systemRuntime } from "../core/index.ts";
import { GITIGNORE_TEMPLATE, POLICY_TEMPLATE, configTemplate } from "./templates.ts";

export class ProjectError extends Error {
  readonly code: "exists" | "missing" | "invalid_name";

  constructor(code: ProjectError["code"], message: string) {
    super(message);
    this.name = "ProjectError";
    this.code = code;
  }
}

export type ProjectPaths = ReturnType<typeof projectPaths>;

/** Where everything lives (spec 5.5). Nothing below `.keraia/` may be visible to a sandboxed process except `jobs`. */
export function projectPaths(root: string) {
  const at = (...parts: string[]) => join(resolve(root), ...parts);
  return {
    root: at(),
    config: at("keraia.toml"),
    policy: at("policy.toml"),
    instructions: at("INSTRUCTIONS.md"),
    library: at("library"),
    out: at("out"),
    work: at("work"),
    bundles: at("bundles"),
    internal: at(".keraia"),
    ledger: at(".keraia", "ledger"),
    blobs: at(".keraia", "blobs"),
    index: at(".keraia", "index"),
    httpCache: at(".keraia", "index", "http"),
    jobs: at(".keraia", "tmp", "jobs"),
  };
}

/** Creates a project in a new or existing folder. Files that are already there are kept. */
export function initProject(root: string, options: { name: string; runtime?: Runtime }): ProjectPaths {
  // The name goes into a TOML string, so characters that need escaping are not allowed.
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,79}$/u.test(options.name)) throw new ProjectError("invalid_name", "a project name has 1 to 80 letters, digits, spaces, dots, dashes or underscores");
  const paths = projectPaths(root);
  const runtime = options.runtime ?? systemRuntime;
  if (existsSync(join(paths.ledger, "events.jsonl"))) throw new ProjectError("exists", `${paths.root} already contains a project`);
  for (const dir of [paths.library, paths.out, paths.work, paths.bundles, paths.internal, paths.ledger, paths.blobs, paths.index, paths.jobs]) ensureDirectory(dir, runtime.sync);
  writeIfAbsent(paths.config, configTemplate(options.name));
  writeIfAbsent(paths.policy, POLICY_TEMPLATE);
  writeIfAbsent(join(paths.root, ".gitignore"), GITIGNORE_TEMPLATE);
  // The ledger comes last: until it exists there is no project, and an interrupted init can be repeated.
  Ledger.create(paths.ledger, [{ type: "project.initialized", actor: KERNEL_ACTOR, data: { kind: "project", name: options.name, format: "keraia/ledger@1" } }], { runtime }).close();
  return paths;
}

function writeIfAbsent(path: string, content: string): void {
  try {
    writeFileSync(path, content, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

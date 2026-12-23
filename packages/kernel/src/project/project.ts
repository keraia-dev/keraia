// SPDX-License-Identifier: AGPL-3.0-only

import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { NewEvent, Policy, ProjectConfig, Sha256 } from "@keraia/schema";
import { BlobStore, HandleIssuer, KERNEL_ACTOR, Ledger, type Projection, type Runtime, ensureDirectory, handleIndex, hashJson, systemRuntime } from "../core/index.ts";
import { parseConfig, parsePolicy, recordedConfig } from "./settings.ts";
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

export interface Project {
  readonly paths: ProjectPaths;
  /** Complete, with private fields: for running, never for recording. */
  readonly config: ProjectConfig;
  readonly policy: Policy;
  /** Hashes as `session.started` needs them; the configuration's is that of its recorded form. */
  readonly configHash: Sha256;
  readonly policyHash: Sha256;
  readonly ledger: Ledger;
  readonly blobs: BlobStore;
  readonly handles: HandleIssuer;
  close(): void;
}

/**
 * Opens a project for writing. `config` and `policy` are the parsed TOML files; reading and
 * parsing them is the caller's part. Settings that differ from the last recorded ones are recorded.
 */
export function openProject(root: string, options: { config: unknown; policy: unknown; runtime?: Runtime }): Project {
  const paths = projectPaths(root);
  if (!existsSync(paths.ledger)) throw new ProjectError("missing", `${paths.root} is not a Keraia project; run init first`);
  const config = parseConfig(options.config);
  const policy = parsePolicy(options.policy);
  const recorded = recordedConfig(config);
  const configHash = hashJson(recorded);
  const policyHash = hashJson(policy);
  const runtime = options.runtime ?? systemRuntime;

  const ledger = Ledger.open(paths.ledger, { runtime });
  try {
    const last = ledger.project(lastSettings);
    const changes: NewEvent[] = [];
    if (last.config !== configHash) changes.push({ type: "config.recorded", actor: KERNEL_ACTOR, data: { config: recorded, hash: configHash } });
    if (last.policy !== policyHash) changes.push({ type: "policy.recorded", actor: KERNEL_ACTOR, data: { policy, hash: policyHash } });
    ledger.append(changes);
    return {
      paths, config, policy, configHash, policyHash, ledger,
      blobs: new BlobStore(paths.blobs, runtime),
      handles: new HandleIssuer(ledger.project(handleIndex), runtime.random),
      close: () => ledger.close(),
    };
  } catch (error) {
    ledger.close();
    throw error;
  }
}

const lastSettings: Projection<{ config?: Sha256; policy?: Sha256 }> = {
  init: () => ({}),
  on: {
    "config.recorded": (state, { data }) => { state.config = data.hash; },
    "policy.recorded": (state, { data }) => { state.policy = data.hash; },
  },
};

function writeIfAbsent(path: string, content: string): void {
  try {
    writeFileSync(path, content, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

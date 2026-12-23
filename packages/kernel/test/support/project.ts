// SPDX-License-Identifier: AGPL-3.0-only

// A project that is opened in one go. The program does it in steps: the server holds the lock and checks the settings first.
import { existsSync } from "node:fs";
import type { NewEvent, Policy, ProjectConfig, Sha256 } from "@keraia/schema";
import { BlobStore, HandleIssuer, KERNEL_ACTOR, Ledger, type Projection, type Runtime, handleIndex, hashJson, systemRuntime } from "../../src/core/index.ts";
import { ProjectError, type ProjectPaths, parseConfig, parsePolicy, projectPaths, recordedConfig } from "../../src/project/index.ts";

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

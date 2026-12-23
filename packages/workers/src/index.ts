// SPDX-License-Identifier: AGPL-3.0-only

export { LayoutError, projectFolder } from "./paths.ts";
export { type Python, PythonError, findPython } from "./python.ts";
export { type Confinement, type SandboxFacts, protectedPaths } from "./confinement.ts";
export { type Sandbox, type SandboxStatus, detectSandbox } from "./sandbox.ts";
export { type Outcome, type PoolOptions, WorkerPool } from "./pool.ts";
export { WorkerExtractor, extractConfinement } from "./extractor.ts";
export {
  type FinishedRun, type PreparedRun, SHELL_LIMITS, Shell, type ShellCommand, ShellError, type ShellErrorCode, type ShellLimits, shellConfinement,
} from "./exec.ts";
export { type FileChange, MANIFEST_LIMITS, ManifestError, type ManifestLimits, compareManifests, readScanned, scanFolder } from "./manifest.ts";
export { LocalChecker, type SupportItem, type SupportOutcome, supportConfinement } from "./checker.ts";

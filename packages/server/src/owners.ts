// SPDX-License-Identifier: AGPL-3.0-only

import type { OperationId } from "./contract/index.ts";

/** Folders of src that may serve operations. `app` stands for the two answers about the server itself. */
export type Owner = "app" | "commands" | "read" | "http" | "stream" | "review" | "jobs" | "sessions" | "sources" | "workspace" | "settings" | "audit" | "build" | "release" | "bundle";

/** Which folder serves which operation. An operation of the contract without an owner does not compile; a route from another folder ends the start. */
export const OWNERS: Readonly<Record<OperationId, Owner>> = {
  getHealth: "app", getCapabilities: "app",
  getCommand: "commands",
  streamEvents: "stream",
  getBlob: "http",
  getProject: "read", listLedgerEvents: "read", listSessions: "read", getSession: "read", listSessionItems: "read", getPlan: "read",
  listDocuments: "read", getDocument: "read", renderDocument: "read", listClaims: "read", getClaim: "read", getFragment: "read",
  listSources: "read", getSource: "read", listSearches: "read", getSearch: "read", listQueue: "read", getRelease: "read", listShellRuns: "read",
  createSession: "sessions", sendInput: "sessions", abortTurn: "sessions", resumeSession: "sessions", branchSession: "sessions", selectBranch: "sessions",
  decideQuery: "sessions", answerEscalation: "sessions", confirmPlan: "sessions",
  importLibrary: "sources", addWebUrls: "sources",
  getWorkspace: "workspace", getWorkspaceHistory: "workspace", restoreWorkspaceFile: "workspace",
  changeGlossary: "review", editClaim: "review", recordDecisions: "review",
  startAudit: "audit",
  listJobs: "jobs", getJob: "jobs", cancelJob: "jobs",
  startBuild: "build",
  startRelease: "release", signRelease: "release",
  exportBundle: "bundle", verifyBundle: "bundle", checkBibliography: "bundle",
  getSettings: "settings", listServices: "settings", askService: "settings", previewSettings: "settings", applySettings: "settings",
};

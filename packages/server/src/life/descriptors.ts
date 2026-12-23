// SPDX-License-Identifier: AGPL-3.0-only

/** What streams leave free for blobs, workers and short requests (LIFE-09). */
const FOR_FILES = 256;

/** How many files this process may have open. Bun has already raised the soft limit as far as it goes. */
export function openFilesLimit(): number {
  const { userLimits } = process.report.getReport() as { userLimits?: { open_files?: { soft?: number | "unlimited" } } };
  const soft = userLimits?.open_files?.soft;
  return typeof soft === "number" ? soft : Infinity;
}

/** The limit of streams under a limit of open files. One is always there, because without it no client can work. */
export const streamsWithin = (openFiles: number, wanted: number): number => Math.max(1, Math.min(wanted, openFiles - FOR_FILES));

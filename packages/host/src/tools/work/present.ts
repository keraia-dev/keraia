// SPDX-License-Identifier: AGPL-3.0-only

// How the tools show files and output to the model. The first line says what it is: data, and nothing that a claim can cite.

import type { WorkChange } from "@keraia/schema";
import type { FinishedRun } from "../../ports.ts";

export const FILE_MARK = "workspace file · not a source";
export const OUTPUT_MARK = "workspace output · not a source · cannot be cited";
/** Of one page of a file, and of the output of a command: about eight thousand tokens. */
export const SHOWN_CHARS = 26_000;
const NAMED_CHANGES = 50;

/** The text of a file, or `undefined` if it is none. A mark at the beginning stays. */
export function textOf(bytes: Uint8Array): string | undefined {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return text.includes("\0") ? undefined : text;
  } catch {
    return undefined;
  }
}

/** Never cuts a character in two. */
const head = (text: string, chars: number) => text.slice(0, chars).replace(/[\ud800-\udbff]$/, "");

/** A character has up to four bytes, and a part of one at an edge is not shown. */
function stream(name: string, bytes: Uint8Array, most: number): string[] {
  if (bytes.length === 0) return [];
  const decode = (part: Uint8Array) => new TextDecoder().decode(part);
  if (bytes.length <= most) return [`${name}:`, decode(bytes)];
  const half = most >> 1;
  const [first, last] = [decode(bytes.subarray(0, half)).replace(/\ufffd$/, ""), decode(bytes.subarray(-half)).replace(/^\ufffd+/, "")];
  return [`${name} (${bytes.length - 2 * half} bytes in the middle are not shown):`, first, "[…]", last];
}

const ENDED = {
  timeout: "It was stopped because its time was over.", aborted: "It was stopped by the user.", disk_low: "It was stopped because the disk is almost full.", memory: "It was stopped because it used too much memory.",
};

/** What the model reads of a command. Everything that is left out is named (WORK-15). */
export function outputOf(run: FinishedRun, changed: readonly WorkChange[], omitted: number): string {
  const kind = ({ before, after }: WorkChange) => (before === null ? "new" : after === null ? "deleted" : "changed");
  const quiet = run.stdout.length + run.stderr.length === 0;
  // The end of the errors says most, so they never take more than a third from the output, nor lose their place to it.
  const errors = Math.min(run.stderr.length, Math.floor(SHOWN_CHARS / 3));
  const all = changed.length + omitted;
  return [
    OUTPUT_MARK,
    `${run.signal === undefined ? `exit code ${run.exit ?? "unknown"}` : `ended by ${run.signal}`} after ${run.durationMs} ms.${run.stopped ? ` ${ENDED[run.stopped]}` : ""}`,
    ...(run.leftovers > 0 ? [`${run.leftovers} processes were still running after the command and were ended.`] : []),
    ...(run.dropped > 0 ? [`The command wrote more than is kept: ${run.dropped} bytes from the middle of its output are lost.`] : []),
    ...(quiet ? ["No output."] : [...stream("stdout", run.stdout, SHOWN_CHARS - errors), ...stream("stderr", run.stderr, Math.floor(SHOWN_CHARS / 3))]),
    ...(run.unlisted !== undefined ? [`The command has run, but the files in work/ cannot all be listed after it: ${run.unlisted}. So nobody can say what it has changed. Until a person has put work/ in order no other command runs.`]
      : all > 0 ? [`Files in work/ that differ from before (${all}):`, ...changed.slice(0, NAMED_CHANGES).map((change) => `- ${JSON.stringify(change.path)}, ${kind(change)}`)] : ["No file in work/ differs from before."]),
    ...(all > Math.min(changed.length, NAMED_CHANGES) ? [`- and ${all - Math.min(changed.length, NAMED_CHANGES)} more`] : []),
  ].join("\n");
}

/** Whole lines from `offset` on, the first line being 1, as many as fit. */
export function pageOf(text: string, offset: number, limit: number): { lines: string; from: number; to: number; of: number; isCut: boolean } {
  const all = text.split("\n");
  if (all.length > 1 && all.at(-1) === "") all.pop();
  let size = 0;
  let to = offset - 1;
  while (to < all.length && to - offset + 1 < limit && size + all[to]!.length + 1 <= SHOWN_CHARS) size += all[to++]!.length + 1;
  // One line that is longer than a page.
  const isCut = to === offset - 1 && to < all.length;
  return { lines: isCut ? head(all[to++]!, SHOWN_CHARS) : all.slice(offset - 1, to).join("\n"), from: offset, to, of: all.length, isCut };
}

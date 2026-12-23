// SPDX-License-Identifier: AGPL-3.0-only

// Exact replacements in a text (spec 7.2). Nothing is normalised, trimmed or guessed: scientific notation would not
// survive it. The one allowance is that a line end in `old` also matches CR LF in the file.

export interface TextEdit { old: string; new: string }
export type EditProblem = "empty" | "not_found" | "ambiguous" | "overlap" | "no_change";

export class EditError extends Error {
  readonly code: EditProblem;
  /** Which of the edits, from 0. */
  readonly edit: number;
  /** How often its text occurs. */
  readonly count: number;

  constructor(code: EditProblem, edit: number, count = 0) {
    super(`edit ${edit}: ${code}`);
    this.name = "EditError";
    this.code = code;
    this.edit = edit;
    this.count = count;
  }
}

/** All edits refer to the text as it is, and all are made or none. Each `old` occurs once, unless `all` is set. */
export function applyEdits(text: string, edits: readonly TextEdit[], all = false): string {
  const usesCrLf = text.includes("\r\n") && !/(?<!\r)\n/.test(text);
  const [plain, places] = withoutCr(text);
  const cuts: { from: number; to: number; by: string; edit: number }[] = [];
  for (const [edit, { old, new: by }] of edits.entries()) {
    const wanted = old.replaceAll("\r\n", "\n");
    if (wanted === "" || !wanted.isWellFormed()) throw new EditError("empty", edit);
    const found = occurrences(plain, wanted, all);
    if (found.length === 0) throw new EditError("not_found", edit);
    if (found.length > 1 && !all) throw new EditError("ambiguous", edit, found.length);
    const replacement = usesCrLf ? by.replaceAll("\r\n", "\n").replaceAll("\n", "\r\n") : by;
    for (const at of found) cuts.push({ from: places(at), to: places(at + wanted.length), by: replacement, edit });
  }
  cuts.sort((a, b) => a.from - b.from);
  let result = "";
  let done = 0;
  for (const { from, to, by, edit } of cuts) {
    if (from < done) throw new EditError("overlap", edit);
    result += text.slice(done, from) + by;
    done = to;
  }
  result += text.slice(done);
  if (result === text) throw new EditError("no_change", 0);
  return result;
}

/** Every place, also those that overlap: two of them are no less ambiguous. With `apart` only those that can all be replaced. */
function occurrences(text: string, wanted: string, apart: boolean): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(wanted); at !== -1; at = text.indexOf(wanted, at + (apart ? wanted.length : 1))) found.push(at);
  return found;
}

/** The text with LF for CR LF, and where a place in it is in the original. Between CR and LF there is none. */
function withoutCr(text: string): [plain: string, places: (at: number) => number] {
  const removed: number[] = [];
  for (let at = text.indexOf("\r\n"); at !== -1; at = text.indexOf("\r\n", at + 2)) removed.push(at - removed.length);
  const before = (at: number) => {
    let [low, high] = [0, removed.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (removed[middle]! < at) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  return [text.replaceAll("\r\n", "\n"), (at) => at + before(at)];
}

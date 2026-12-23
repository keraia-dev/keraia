// SPDX-License-Identifier: AGPL-3.0-only

import type { StreamFrame } from "../contract/index.ts";

/** Every frame of the contract. A new one does not compile until somebody has decided what the client does with it. */
const KNOWN: Readonly<Record<StreamFrame["event"], true>> = {
  hello: true, ledger: true, caught_up: true, behind: true, session: true, job: true, status: true, delta: true, progress: true, heartbeat: true, bye: true,
};
const END = "\n\n";

/**
 * Turns bytes that arrive in any portions into frames (events.md 2). A frame counts when its empty line has arrived; the
 * part of one with which a connection ends is never looked at. Throws for a frame that nobody can read.
 */
export class FrameParser {
  readonly #utf8 = new TextDecoder("utf-8", { fatal: true });
  #rest = Buffer.alloc(0);

  push(bytes: Uint8Array): StreamFrame[] {
    // The end of a frame may lie on both sides of the border.
    let searched = Math.max(0, this.#rest.length - 1);
    const all = Buffer.concat([this.#rest, bytes]);
    const frames: StreamFrame[] = [];
    let from = 0;
    for (let end = all.indexOf(END, searched); end !== -1; end = all.indexOf(END, searched)) {
      const frame = parse(this.#utf8.decode(all.subarray(from, end)));
      if (frame) frames.push(frame);
      from = searched = end + END.length;
    }
    this.#rest = all.subarray(from);
    return frames;
  }
}

/** `undefined` for a comment and for a frame that a later version of the contract may have added. */
function parse(text: string): StreamFrame | undefined {
  const fields = new Map(text.split("\n").map((line): [string, string] => {
    const colon = line.indexOf(":");
    return [line.slice(0, colon), line.slice(colon + 1).replace(/^ /, "")];
  }));
  const event = fields.get("event");
  if (event === undefined || !Object.hasOwn(KNOWN, event)) return undefined;
  const id = fields.get("id");
  return { event, ...(id !== undefined && { id }), data: JSON.parse(fields.get("data") ?? "") as unknown } as StreamFrame;
}

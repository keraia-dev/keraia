// SPDX-License-Identifier: AGPL-3.0-only

// HTTP. Phase 1. `getBlob`: stored bytes and ranges of them, sent from the file and never as what they are, because an
// HTML page or an SVG from a source would otherwise run on the origin of the API and could sign (HTTP-12).

import { createHash } from "node:crypto";
import { BlobError } from "@keraia/kernel/core";
import { type BlobRef, SALTED_CLASSES, type Sha256 } from "@keraia/schema";
import { refuse } from "../codes.ts";
import type { BlobFiles, Clock, Core, CreateModule } from "../ports/index.ts";
import { RefusalWithHeaders } from "./answers.ts";
import { type Served, blobNames } from "./names.ts";
import { rangeOf } from "./range.ts";

/** A client that loads a large file in parts does not make us read all of it for every part. */
const TRUST_MS = 60_000;

type File = Awaited<ReturnType<BlobFiles["open"]>>;

export const createRawAnswers: CreateModule = ({ history, blobs, clock }: Pick<Core, "history" | "blobs" | "clock">) => {
  const check = checker(blobs, clock);
  return {
    routes: {
      getBlob: {
        async respond({ params: { sha256 }, headers }) {
          const { blob, mediaType, bytes } = history.read((state) => find(state.of(blobNames), sha256));
          const file = await orRefuse(blobs.open(blob));
          const { size } = file;
          if (bytes !== undefined && size !== bytes) throw refuse("blob_corrupt");
          const etag = `"${sha256}"`;
          const part = rangeOf(headers, size, etag);
          if (part === "outside") throw new RefusalWithHeaders(refuse("range_not_satisfiable"), { "Content-Range": `bytes */${size}` });
          await orRefuse(check(blob, file, part !== undefined));
          const { from, to } = part ?? { from: 0, to: size };
          return new Response(body(file, from, to, part === undefined && headers.has("range")), {
            status: part ? 206 : 200,
            headers: {
              "Content-Type": "application/octet-stream",
              "Content-Disposition": `attachment; filename="${sha256}"`,
              "Keraia-Media-Type": mediaType,
              "Accept-Ranges": "bytes",
              ETag: etag,
              "Cache-Control": "private, max-age=31536000, immutable",
              ...(part && { "Content-Range": `bytes ${from}-${to - 1}/${size}` }),
            },
          });
        },
      },
    },
  };
};

function find({ served, known }: { served: ReadonlyMap<Sha256, Served>; known: ReadonlySet<Sha256> }, name: Sha256): Served {
  const found = served.get(name);
  if (!found) throw refuse(known.has(name) ? "blob_not_served" : "not_found");
  return found;
}

/**
 * The file itself, so that a reader who stops reading costs no memory. Bun cuts a whole file by itself when the request
 * has a `Range`; where we have decided to ignore that header, the bytes pass through a stream Bun does not look into.
 */
const body = (file: File, from: number, to: number, ignored: boolean): Blob | ReadableStream => (ignored ? file.slice(from, to).stream().pipeThrough(new TransformStream()) : file.slice(from, to));

/** Compares the stored bytes with their name: for a whole blob every time, for a part of one once in a while. */
function checker(blobs: BlobFiles, clock: Clock): (blob: BlobRef, file: File, part: boolean) => Promise<void> {
  const good = new Map<Sha256, { size: number; until: number }>();
  const running = new Map<Sha256, Promise<void>>();

  return (blob, file, part) => {
    const known = good.get(blob.sha256);
    if (part && known && known.size === file.size && clock.monotonic() < known.until) return Promise.resolve();
    // Whoever asks meanwhile gets the same result.
    let check = running.get(blob.sha256);
    if (!check) {
      good.delete(blob.sha256);
      check = verify(blobs, blob, file).then(() => {
        for (const [name, { until }] of good) if (until <= clock.monotonic()) good.delete(name);
        good.set(blob.sha256, { size: file.size, until: clock.monotonic() + TRUST_MS });
      }).finally(() => running.delete(blob.sha256));
      running.set(blob.sha256, check);
    }
    return check;
  };
}

async function verify(blobs: BlobFiles, blob: BlobRef, file: File): Promise<void> {
  // The salt of a private blob is part of its hash and known to the store only.
  if ((SALTED_CLASSES as readonly string[]).includes(blob.class)) return void await blobs.read(blob);
  const hash = createHash("sha256");
  // In pieces, with other work between them: 50 MB at once would hold up everybody.
  for await (const piece of file.slice(0, file.size).stream()) hash.update(piece);
  if (`sha256:${hash.digest("hex")}` !== blob.sha256) throw new BlobError("corrupt", "the stored bytes do not match their hash");
}

async function orRefuse<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof BlobError && error.code === "missing") throw refuse("blob_missing");
    if (error instanceof BlobError && error.code === "corrupt") throw refuse("blob_corrupt");
    throw error;
  }
}

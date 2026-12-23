// SPDX-License-Identifier: AGPL-3.0-only

// The one way in which a ZIP archive of a bundle is written (docs/bundle-format.md, section 2). The verifier makes the
// same headers from what an archive claims and compares bytes, so there is no second reading of the format anywhere.

/** `name` with the top folder; `crc` is the CRC-32 of the content. */
export interface ArchiveEntry { readonly name: string; readonly bytes: number; readonly crc: number }

const VERSION = 20;
/** 1980-01-01, the first day a ZIP file can name. */
const DATE = 0x0021;
export const [LOCAL_BYTES, CENTRAL_BYTES, END_BYTES] = [30, 46, 22];
export const [LOCAL, CENTRAL, END] = [0x04034b50, 0x02014b50, 0x06054b50];

export const TOP = /^[a-z0-9][a-z0-9.-]{0,99}$/;

function record(size: number, name: string, fields: readonly (readonly [bytes: 2 | 4, value: number])[]): Buffer {
  const bytes = Buffer.alloc(size + name.length);
  bytes.write(name, size, "latin1");
  let at = 0;
  for (const [width, value] of fields) at = width === 2 ? bytes.writeUInt16LE(value, at) : bytes.writeUInt32LE(value, at);
  return bytes;
}

/** Version needed, flags, method, time, date, CRC-32, both sizes, length of the name, length of extra fields. */
const common = ({ name, bytes, crc }: ArchiveEntry) => [[2, VERSION], [2, 0], [2, 0], [2, 0], [2, DATE], [4, crc], [4, bytes], [4, bytes], [2, name.length], [2, 0]] as const;

export const localHeader = (entry: ArchiveEntry): Buffer => record(LOCAL_BYTES, entry.name, [[4, LOCAL], ...common(entry)]);

/** Behind the common fields: length of the comment, disk, internal and external attributes, offset of the local header. */
export const centralHeader = (entry: ArchiveEntry, offset: number): Buffer => record(CENTRAL_BYTES, entry.name, [[4, CENTRAL], [2, VERSION], ...common(entry), [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]);

export const endRecord = (count: number, size: number, offset: number): Buffer => record(END_BYTES, "", [[4, END], [2, 0], [2, 0], [2, count], [2, count], [4, size], [4, offset], [2, 0]]);

export const archiveSize = (entries: Iterable<Pick<ArchiveEntry, "name" | "bytes">>): number => {
  let size = END_BYTES;
  for (const { name, bytes } of entries) size += LOCAL_BYTES + CENTRAL_BYTES + 2 * name.length + bytes;
  return size;
};

/** Names of a bundle are ASCII, so the order of their bytes is that of their code units. */
export const byName = (a: { readonly path: string }, b: { readonly path: string }): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

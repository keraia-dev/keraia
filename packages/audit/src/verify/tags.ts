// SPDX-License-Identifier: AGPL-3.0-only

// The tag files of the bag against its files (docs/bundle-format.md, section 3).

import type { BundleHead } from "@keraia/schema";
import { BAGIT, bagInfo, bagInfoOf, manifest } from "../bundle/bag.ts";
import type { ChainItem } from "../bundle/refs.ts";
import type { Container } from "./container.ts";
import type { Findings } from "./findings.ts";

const INFO = /^Bag-Software-Agent: keraia-kernel\/[^\r\n]+\nBagging-Date: \d{4}-\d\d-\d\d\nExternal-Identifier: sha256:[0-9a-f]{64}\nPayload-Oxum: (\d+)\.(\d+)\n$/;
const LINE = /^([0-9a-f]{64})[ \t]+(?:\*|\.\/)*(.+?)\r?$/i;
const text = (container: Container, path: string) => Buffer.from(container.content(path)).toString("latin1");

/** Which files a manifest names. One that is written in another way is still understood, so that a reader hears which files are wrong. */
function listed(container: Container, path: string): Map<string, string> {
  return new Map(text(container, path).split("\n").flatMap((line) => { const [, hash, name] = LINE.exec(line) ?? []; return hash && name ? [[name, `sha256:${hash.toLowerCase()}`] as const] : []; }));
}

export function checkTags(container: Container, findings: Findings): void {
  const files = [...container.read].map(([path, { bytes, sha256 }]) => ({ path, bytes, sha256 }));
  const payload = files.filter(({ path }) => path.startsWith("data/"));
  const tags = ["bag-info.txt", "bagit.txt", "manifest-sha256.txt"].map((name) => files.find(({ path }) => path === name)!);
  for (const [name, wanted] of [["manifest-sha256.txt", payload], ["tagmanifest-sha256.txt", tags]] as const) {
    const known = listed(container, name);
    let isRight = true;
    const add = (code: "file_not_listed" | "file_missing" | "hash_mismatch", path: string) => { isRight = false; findings.add("manifest", code, { path }); };
    for (const { path, sha256 } of wanted) {
      const hash = known.get(path);
      if (hash === undefined) add("file_not_listed", path);
      else if (hash !== sha256) add("hash_mismatch", path);
      known.delete(path);
    }
    for (const path of known.keys()) add("file_missing", path);
    if (isRight && text(container, name) !== manifest(wanted)) findings.add("manifest", "bad_tag_file", { path: name, detail: "the lines are right, but not written as the format wants them" });
  }
  if (text(container, "bagit.txt") !== BAGIT) findings.add("manifest", "bad_tag_file", { path: "bagit.txt" });
  const [, bytes, count] = INFO.exec(text(container, "bag-info.txt")) ?? [];
  if (Number(bytes) !== payload.reduce((sum, file) => sum + file.bytes, 0) || Number(count) !== payload.length) findings.add("manifest", "bad_tag_file", { path: "bag-info.txt", detail: "not the form of the format, or not the sizes of the files" });
}

/** The label has a version, a day and a hash that follow from the chain. So it is compared once the chain is known to be whole. */
export function checkLabel(container: Container, items: readonly ChainItem[], head: BundleHead, findings: Findings): void {
  const info = bagInfoOf(items, head);
  const payload = [...container.read].flatMap(([path, { bytes, sha256 }]) => (path.startsWith("data/") ? [{ path, bytes, sha256 }] : []));
  if (!info || text(container, "bag-info.txt") !== bagInfo(info, payload)) findings.add("manifest", "bad_tag_file", { path: "bag-info.txt", detail: "the version, the day or the identifier is not that of the ledger" });
}

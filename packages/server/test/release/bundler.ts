// SPDX-License-Identifier: AGPL-3.0-only

// Stands for BUNDLE: writes a file for a signed release, renames it into place and records it, as the port asks.

import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { releasesState } from "@keraia/host";
import { hashJson } from "@keraia/kernel/core";
import type { Bundles, Core } from "../../src/ports/index.ts";
import { KERNEL } from "../../../kernel/test/document/support/desk.ts";

export const bundler = ({ journal, site, steps }: Core): Bundles => ({
  async release(release) {
    const record = journal.read((state) => state.of(releasesState).releases.get(release)!);
    const { signed, bundle } = record;
    const event = bundle ?? await write();
    const { file, sha256, bytes, format, profile, head } = event.data;
    return { file, sha256, bytes, format, profile, release, document: signed!.data.document, head: `${head.seq}.${head.hash.slice(7, 23)}`, at: event.ts };

    async function write() {
      const [file, content] = [`bundles/${release}.zip`, JSON.stringify(signed!.data)];
      mkdirSync(join(site.root, "bundles"), { recursive: true });
      writeFileSync(join(site.root, `${file}.part`), content);
      await steps.reach("bundle.half");
      renameSync(join(site.root, `${file}.part`), join(site.root, file));
      const { events } = await journal.record((tx) => {
        tx.append({ type: "bundle.exported", actor: KERNEL, data: { file, sha256: hashJson(content), bytes: content.length, format: "bundle@1.1", profile: "release", document: signed!.data.document, release, head: { seq: tx.head.seq, hash: tx.head.hash }, included: { chat: false, modelTraffic: false, work: false } } });
      });
      return events[0] as NonNullable<typeof bundle>;
    }
  },
});

// SPDX-License-Identifier: AGPL-3.0-only

// Runs check-bib of one copy of this repository on one bibliography, with empty caches and without keys, and
// writes report.json and requests.jsonl. The client names itself generically: a benchmark identifies nobody.
// Usage: node eval/scripts/check-bib.ts <copy of the repository> <file.bib> <folder>

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

type Kernel = typeof import("../../packages/kernel/src/core/index.ts");
type Network = typeof import("../../packages/kernel/src/net/index.ts");
type Sources = typeof import("../../packages/sources/src/index.ts");

const [code, bib, folder] = process.argv.slice(2) as [string, string, string];
const load = async <T>(path: string): Promise<T> => (await import(pathToFileURL(join(code, "packages", path)).href)) as T;
const { BlobStore } = await load<Kernel>("kernel/src/core/index.ts");
const { createHttpTransport, createNet } = await load<Network>("kernel/src/net/index.ts");
const { RegistryClient, checkBibliography, readBibliography } = await load<Sources>("sources/src/index.ts");

const send = createHttpTransport();
const net = createNet({
  blobs: new BlobStore(join(folder, "blobs")), cacheDir: join(folder, "http"),
  async transport(request) {
    const at = Date.now() / 1000;
    const note = (result: { status: number } | { error: string }) => appendFileSync(join(folder, "requests.jsonl"), `${JSON.stringify({ at, url: request.url.href, ms: Math.round(Date.now() - at * 1000), ...result })}\n`);
    try {
      const response = await send({ ...request, headers: { ...request.headers, "user-agent": "citation-benchmark/0.1" } });
      note({ status: response.status });
      return response;
    } catch (error) {
      note({ error: (error as Error).name });
      throw error;
    }
  },
});
const { entries } = await checkBibliography(readBibliography({ path: "refs.bib", content: readFileSync(bib) }), new RegistryClient({ net }), (done, total) => console.log(`${done}/${total}`));
writeFileSync(join(folder, "report.json"), `${JSON.stringify(entries.map(({ entry: { key }, verdict, reasons, flags, resolved, differences, corrections, notices, found, silent }) => ({ key, verdict, reasons, flags, resolved, differences, corrections, notices, found, silent })), null, 1)}\n`);

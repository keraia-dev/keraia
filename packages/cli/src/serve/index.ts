// SPDX-License-Identifier: AGPL-3.0-only

import manifest from "../../package.json" with { type: "json" };
import { run } from "@keraia/server/run";
import { systemSeams } from "@keraia/server/seams";
import { jsonLine } from "@keraia/server/start";
import { USAGE, parseServe } from "./arguments.ts";
import { launch } from "./launch.ts";

/** `keraia serve`: this process becomes the server of the folder. With `--detach` it is the launcher of one in the background. */
export async function serve(folder: string, args: readonly string[]): Promise<void> {
  let options;
  try {
    options = parseServe(args);
  } catch (error) {
    process.stderr.write(`keraia serve: ${(error as Error).message}\n${USAGE}\n`);
    process.exit(2);
  }
  if (options.detach) {
    const line = await launch(folder, options);
    process.stdout.write(jsonLine(line), () => process.exit(line.ok ? 0 : 1));
    return;
  }
  const { port, origins, trust, acceptLedger } = options;
  await run([folder], {
    version: manifest.version, seams: systemSeams(), ...(port !== undefined && { tcp: { port, origins } }),
    consent: { ...(trust !== undefined && { trust }), ...(acceptLedger !== undefined && { acceptLedger }) },
  });
}

// SPDX-License-Identifier: AGPL-3.0-only

import manifest from "../package.json" with { type: "json" };

/** Answers `--version` with the one place where the version stands, and everything else with the help. */
export async function about(program: string, word: string, help: string): Promise<void> {
  await new Promise<void>((done) => { process.stdout.write(word === "--version" ? `${program} ${manifest.version}\n` : help, () => { done(); }); });
}

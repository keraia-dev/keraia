// SPDX-License-Identifier: AGPL-3.0-only

import manifest from "../package.json" with { type: "json" };

/** The second line of `--version`: the license and where the source is. Nothing is printed while it is empty. */
const LICENSE_AND_SOURCE = "License: AGPL-3.0-only. Source: https://github.com/keraia-dev/keraia";

/** Answers `--version` with the one place where the version stands, and everything else with the help. */
export async function about(program: string, word: string, help: string): Promise<void> {
  const version = [`${program} ${manifest.version}`, LICENSE_AND_SOURCE].filter(Boolean).join("\n");
  await new Promise<void>((done) => { process.stdout.write(word === "--version" ? `${version}\n` : help, () => { done(); }); });
}

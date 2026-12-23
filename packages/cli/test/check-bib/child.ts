// SPDX-License-Identifier: AGPL-3.0-only

// The command in a process of its own, so that a test can kill it. Arguments: folder, log, then those of the command.
// The log gets one line for every request before it is answered.

import { appendFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { checkBib } from "../../src/check-bib/run.ts";
import { everybody, transportOf } from "./support.ts";

const [folder, log, ...args] = process.argv.slice(2) as [string, string, ...string[]];
const answer = transportOf(everybody, (url) => { appendFileSync(log, `${url}\n`); });
const code = await checkBib(args, {
  folder, variables: { HOME: folder }, isTerminal: { out: false, err: false }, signal: new AbortController().signal,
  out: (text) => { process.stdout.write(text); }, err: () => {},
  net: { sleep: () => delay(1), resolve: async () => ["93.184.215.14"], transport: async (request) => { await delay(20); return answer(request); } },
});
process.exit(code === "interrupted" ? 130 : code);

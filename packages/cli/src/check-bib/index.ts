// SPDX-License-Identifier: AGPL-3.0-only

import { checkBib } from "./run.ts";

const SIGNALS = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;

/** The command as a process: signals, streams and the exit code. */
export async function runCheckBib(folder: string, args: readonly string[]): Promise<void> {
  const stop = new AbortController();
  let interrupted: number | undefined;
  for (const [signal, code] of Object.entries(SIGNALS)) process.once(signal, () => { interrupted ??= code; stop.abort(); });
  // Whoever closes the pipe early has seen enough, but the exit code is still the result.
  process.stdout.on("error", () => {});
  const code = await checkBib(args, {
    folder, variables: process.env, signal: stop.signal,
    out: (text) => new Promise<void>((done) => { process.stdout.write(text, () => { done(); }); }),
    err: (text) => process.stderr.write(text),
    isTerminal: { out: process.stdout.isTTY === true, err: process.stderr.isTTY === true },
  });
  // Requests that nobody waits for any more would keep the process alive.
  process.exit(code === "interrupted" ? interrupted ?? SIGNALS.SIGINT : code);
}

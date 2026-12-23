// SPDX-License-Identifier: AGPL-3.0-only

import { verify } from "./run.ts";

const SIGNALS = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;

/** The command as a process: signals, streams and the exit code. */
export async function runVerify(folder: string, args: readonly string[]): Promise<void> {
  const stop = new AbortController();
  let interrupted: number | undefined;
  for (const [signal, code] of Object.entries(SIGNALS)) process.once(signal, () => { interrupted ??= code; stop.abort(); });
  // Whoever closes the pipe early has seen enough, but the exit code is still the answer.
  process.stdout.on("error", () => {});
  const code = await verify(args, {
    folder, variables: process.env, signal: stop.signal, isTerminal: process.stderr.isTTY === true,
    out: (text) => new Promise<void>((done) => { process.stdout.write(text, () => { done(); }); }),
    err: (text) => process.stderr.write(text),
  });
  process.exit(code === "interrupted" ? interrupted ?? SIGNALS.SIGINT : code);
}

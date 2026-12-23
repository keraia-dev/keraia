// SPDX-License-Identifier: AGPL-3.0-only

/** The standard input of a stand-in, line by line, while it is still open. Splits at line feeds only. */
export async function* inputLines(): AsyncGenerator<string, undefined> {
  let rest = "";
  for await (const text of process.stdin.setEncoding("utf8")) {
    const lines = (rest + String(text)).split("\n");
    rest = lines.pop()!;
    yield* lines;
  }
  return undefined;
}

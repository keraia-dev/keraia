// SPDX-License-Identifier: AGPL-3.0-only

/**
 * What the log may say about an exception: its class and the place in our own code. Never its message, which can
 * contain keys, addresses or text of a document.
 */
export function factsOf(error: unknown): { error: string; at?: string } {
  if (!(error instanceof Error)) return { error: typeof error };
  const at = [...(error.stack ?? "").matchAll(/packages\/(\w+\/src\/[\w/.-]+:\d+)/g)].slice(0, 3).map(([, place]) => place).join(" < ");
  return { error: error.name, ...(at !== "" && { at }) };
}

/** The system has no descriptor left for a blob. That ends when clients go, and whoever stores blobs has recorded nothing yet. */
export class NoDescriptor extends Error {
  override readonly name = "NoDescriptor";
}

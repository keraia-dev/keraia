// SPDX-License-Identifier: AGPL-3.0-only

/** Real time a test waits for something that should happen at once. Generous, because the machine may be busy. */
const PATIENCE_MS = 10_000;

/** A test that waits for something that never comes should say what, instead of running into the limit of the runner. */
export function within<T>(promise: Promise<T>, what: () => string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(what())), PATIENCE_MS);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

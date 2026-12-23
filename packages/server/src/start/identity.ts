// SPDX-License-Identifier: AGPL-3.0-only

import { lstatSync } from "node:fs";

/** What is at this path, by device and number and not by name. */
export const identityOf = (path: string): string | undefined => {
  const file = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  return file && `${file.dev}:${file.ino}`;
};

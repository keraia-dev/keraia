// SPDX-License-Identifier: AGPL-3.0-only

// Runs in a thread of its own: the scan of a library reads and hashes every file and never yields.

import { type LibraryScan, scanFolder } from "@keraia/sources";

declare const self: { onmessage: ((event: { data: string }) => void) | null; postMessage(answer: LibraryScan): void };

self.onmessage = ({ data }) => { self.postMessage(scanFolder(data)); };

// SPDX-License-Identifier: AGPL-3.0-only

// BUNDLE. exportBundle, verifyBundle and checkBibliography, and the bundle that RELEASE promises with a signature. The
// exporter and the verifier are in packages/audit; here is what a server adds: jobs, places on the disk and the record.

import { type CreateModule, bundleView } from "../ports/index.ts";
import { checkBibliography } from "./bibliography.ts";
import { bundlesOf, createExporter, exportBundle, findExport, jobOf } from "./export.ts";
import { clearUnfinished } from "./files.ts";
import { verifyBundle } from "./verify.ts";

/** Before RELEASE goes on with what a signature has promised. */
const BEFORE_RELEASES = 80;

export const createBundle: CreateModule = (core) => {
  const exporter = createExporter(core);
  core.jobs.recall?.((state, id) => {
    const event = findExport(state, id);
    return event && { ...jobOf(event), result: { bundle: bundleView(event) } };
  });
  return {
    routes: {
      exportBundle: { command: exportBundle(core, exporter) },
      verifyBundle: { command: verifyBundle(core) },
      checkBibliography: { command: checkBibliography(core, exporter) },
    },
    bundles: bundlesOf(core, exporter),
    recovery: [{ name: "bundles", order: BEFORE_RELEASES, before: async () => { clearUnfinished(core.site.root); }, closing() {} }],
  };
};

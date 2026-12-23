// SPDX-License-Identifier: AGPL-3.0-only

import { verifyBundle as verify } from "@keraia/audit/verify";
import { hashJson } from "@keraia/kernel/core";
import type { VerifyRefusal, VerifyReport } from "@keraia/schema";
import { refuse } from "../codes.ts";
import type { ProjectPath, Verification } from "../contract/index.ts";
import type { CommandHandler, Core } from "../ports/index.ts";
import { bundleFile } from "./files.ts";
import { asking, portOf } from "./registries.ts";
import { inThread } from "./thread.ts";

/** What the contract has no word for is never shown as more than it is: not checked, with the reason. */
export function verificationOf(file: ProjectPath, { exit, steps, assurance }: VerifyReport): Verification {
  return {
    file, exit,
    steps: steps.map(({ step, outcome, reason }) => (outcome === "not_checked" ? { step, outcome: "not_applicable", reason: reason ?? "not_checked" } : { step, outcome, ...(reason !== undefined && { reason }) })),
    assurance: assurance.map(({ id, status, because: [reason] }) => ({ id, status: status === "full" || status === "consistency" ? status : "not_checked", ...(reason !== undefined && { reason }) })),
  };
}

function refusalOf({ error: { code } }: VerifyRefusal): Error {
  if (code === "unsupported_version") return refuse("invalid_request", { fields: [{ path: "/file", problem: "comes from a newer version of the format" }] });
  if (code === "unreadable") return refuse("invalid_request", { fields: [{ path: "/file", problem: "cannot be read as a bundle" }] });
  return new Error("the verifier has a defect");
}

/** `verifyBundle`: what `keraia-kernel verify` says of a file in `bundles/`. */
export function verifyBundle(core: Pick<Core, "jobs" | "site" | "net" | "clock">): CommandHandler<"verifyBundle"> {
  const { jobs, site: { root } } = core;
  return {
    decide(_, { body }) {
      const { file, online } = body;
      bundleFile(root, file);
      const equal = hashJson(body);
      const running = jobs.admit("verify_bundle", equal);
      const job = running ?? jobs.start({
        kind: "verify_bundle", equal,
        async run({ signal, progress }) {
          progress("checking the bundle", 0);
          const path = bundleFile(root, file);
          // The registries are asked from here. The verifier itself gives the others their turn.
          const answer = await (online ? verify(path, { signal, online: portOf(asking(core, signal), signal) }) : inThread(signal, (thread) => thread.verify(path)));
          if (answer.exit === 3) throw refusalOf(answer);
          return { verification: verificationOf(file, answer) };
        },
      });
      return { changed: running === undefined, body: { job: jobs.view(job)! } };
    },
    answer() { throw new Error("a check of a bundle leaves no event"); },
  };
}

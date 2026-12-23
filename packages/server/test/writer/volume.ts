// SPDX-License-Identifier: AGPL-3.0-only

// Real volumes for real faults: a small disk image that can fill up or be taken away. macOS only.

import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "./support.ts";

export interface Volume {
  readonly mount: string;
  /** Like pulling the plug: nobody is asked, and open files stop working. */
  detach(): void;
  attach(): void;
}

const hdiutil = (...args: string[]): void => { execFileSync("hdiutil", args, { stdio: ["ignore", "ignore", "pipe"] }); };

/** The volume is taken away after `use`, whatever happens in it. */
export function withVolume<T>({ megabytes = 12, format = "APFS" }: { megabytes?: number; format?: "APFS" | "HFS+" }, use: (volume: Volume) => T): T {
  const folder = scratch();
  const [image, mount] = [join(folder, "disk.dmg"), join(folder, "v")];
  mkdirSync(mount);
  hdiutil("create", "-size", `${megabytes}m`, "-fs", format, "-volname", "KeraiaTest", image);
  let attached = false;
  const volume: Volume = {
    mount,
    // Without -nobrowse it would appear on the desktop.
    attach() { hdiutil("attach", "-nobrowse", "-mountpoint", mount, image); attached = true; },
    detach() { hdiutil("detach", "-force", mount); attached = false; },
  };
  const end = () => { if (attached) volume.detach(); };
  volume.attach();
  let result: T;
  try {
    result = use(volume);
  } catch (error) {
    end();
    throw error;
  }
  if (result instanceof Promise) return result.finally(end) as T;
  end();
  return result;
}

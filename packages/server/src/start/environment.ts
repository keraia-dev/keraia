// SPDX-License-Identifier: AGPL-3.0-only

/** Variables with which a file of the project, or whoever set them, could put code into this program or into Python. */
const LOADS_CODE = /^(BUN_|DYLD_|PYTHON)|^(NODE_OPTIONS|LD_PRELOAD)$/;

/** Removes them, for this process and for all it starts. */
export function cleanEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  for (const name of Object.keys(environment)) if (LOADS_CODE.test(name)) delete environment[name];
  return environment;
}

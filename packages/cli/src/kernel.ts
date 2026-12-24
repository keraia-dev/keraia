// SPDX-License-Identifier: AGPL-3.0-only

// The program `keraia-kernel`, started by ../bin/keraia-kernel with the folder of the caller as first argument. There is
// no model code in it: whatever it says, it says without a model. No top-level await, for the reason given in
// packages/server/src/main.ts.

const COMMANDS: Readonly<Record<string, (folder: string, args: readonly string[]) => Promise<void>>> = {
  "check-bib": async (folder, args) => (await import("./check-bib/index.ts")).runCheckBib(folder, args),
  ledger: async (folder, args) => (await import("./ledger/index.ts")).runLedger(folder, args),
  verify: async (folder, args) => (await import("./verify/index.ts")).runVerify(folder, args),
};

/** Codes 1 to 3 are results of a check, so nothing that broke may end with one of them, as it would by default. */
const BROKEN = 4;
const broken = (error: unknown): never => {
  process.stderr.write(`keraia-kernel: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(BROKEN);
};
process.on("uncaughtException", broken);
process.on("unhandledRejection", broken);

const USAGE = `usage: keraia-kernel ${Object.keys(COMMANDS).join("|")} [options]\n`;
const HELP = `${USAGE}
  keraia-kernel check-bib <file>        look up every reference of a .bib, .tex, .bbl or CSL .json file
  keraia-kernel verify <bundle>         check an audit bundle, without a network
  keraia-kernel ledger check|recover    check or repair the ledger of the project in this folder
  keraia-kernel --version               say the version

Each command has a --help of its own, except ledger.
`;

const [folder, name = "", ...args] = process.argv.slice(2);
const isQuestion = ["--version", "--help", "-h", "help"].includes(name);
const command = isQuestion ? async () => (await import("./about.ts")).about("keraia-kernel", name, HELP) : Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
if (folder === undefined || !command) {
  process.stderr.write(USAGE);
  process.exit(BROKEN);
}
command(folder, args).catch(broken);

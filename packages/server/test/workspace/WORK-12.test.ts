// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { newProject } from "../support/project.ts";
import { PATIENT, contentOf, eventsOf, put, startCalls, until } from "./support.ts";

/** Every way to the terminal of the person: by the name it has for its own processes, by its real name, and by typing into it. */
const REACH = `
import fcntl, json, os, sys, termios
said = {}
def attempt(name, act):
    try:
        act()
        said[name] = "done"
    except OSError as error:
        said[name] = type(error).__name__
device, marker = open("device").read(), open("marker").read()
said["descriptors"] = []
for n in range(256):
    try:
        os.fstat(n)
        said["descriptors"].append(n)
    except OSError:
        pass
def print_to(path):
    with open(path, "w") as terminal:
        terminal.write(marker)
def type_into(path):
    fd = os.open(path, os.O_RDWR)
    for letter in marker:
        fcntl.ioctl(fd, termios.TIOCSTI, letter.encode())
for path in ("/dev/tty", device):
    attempt("print to " + ("tty" if path == "/dev/tty" else "device"), lambda: print_to(path))
    attempt("type into " + ("tty" if path == "/dev/tty" else "device"), lambda: type_into(path))
said["input"] = sys.stdin.read()
print(json.dumps(said))
`;

describe("WORK-12 the terminal and the open files of the server", () => {
  test("WORK-12 a command has neither, although the server runs in a terminal with everything open", { ...PATIENT, skip: process.platform === "darwin" ? false : "script(1) has other arguments there" }, async () => {
    const root = newProject();
    const transcript = `${root}.typescript`;
    // The test reads the first line of the server. All the rest on the terminal is only in the transcript.
    const terminal = 'sleep 60 | /usr/bin/script -qF "$@" | { IFS= read -r line; echo "$line"; cat >/dev/null; }';
    const child = await startCalls(root, { calls: [["shell", { command: "echo $$ > pid; until [ -f marker ]; do sleep 0.05; done; python reach.py" }]], real: true }, (command) => ["/bin/sh", "-c", terminal, "sh", transcript, "/bin/sh", "-c", 'exec "$@" 2>/dev/null', "sh", ...command]);
    await until(() => eventsOf(root, "exec.started").length > 0, "the command did not start");
    const { pid } = JSON.parse(readFileSync(join(root, ".keraia/run/server.json"), "utf8")) as { pid: number };
    // The shell around it is what the test support would end.
    after(() => { try { process.kill(pid, "SIGKILL"); } catch { /* It has ended. */ } });
    const terminalOf = (pid: string) => execFileSync("/bin/ps", ["-o", "tty=", "-p", pid], { encoding: "utf8" }).trim();
    const device = `/dev/${terminalOf(String(pid))}`;
    assert.match(device, /^\/dev\/ttys\d+$/, "the server has a terminal");
    writeFileSync(device, "control-of-the-test");
    await until(() => readFileSync(transcript, "latin1").includes("control-of-the-test"), "whoever may write to the device appears in the transcript");

    const itsPid = () => (contentOf(root, "work/pid") ?? "").trim();
    await until(() => itsPid() !== "", "the command does not say its number");
    assert.equal(terminalOf(itsPid()), "??", "it is in a session without a terminal");

    put(root, "work/reach.py", REACH);
    put(root, "work/device", device);
    put(root, "work/marker", "marker-of-the-command");
    const { content, error } = await child.result(0);
    assert.equal(error, undefined);
    const said = JSON.parse(/^\{.*\}$/m.exec(content)![0]) as Record<string, unknown>;
    const { descriptors, input, ...others } = said;
    assert.deepEqual([descriptors, input], [[0, 1, 2], ""]);
    for (const way of ["print to tty", "type into tty", "print to device", "type into device"]) assert.match(String(others[way]), /Error$/, way);
    assert.ok(!readFileSync(transcript, "latin1").includes("marker-of-the-command"));
  });
});

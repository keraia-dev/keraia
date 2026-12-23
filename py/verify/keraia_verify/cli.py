# SPDX-License-Identifier: Apache-2.0
"""The command. The work is done in a process of its own, so that whatever happens to it ends with 3 and never with a verdict (9.4)."""

import json
import os
import signal
import subprocess
import sys
import threading
import time

from . import NAME, VERSION
from .findings import STEPS
from .verify import Refusal, Verdict, verify

USAGE = f"""usage: {NAME} [--json] [--input FILE] [--copy PATH]... [--patience SECONDS] BUNDLE

Checks an audit bundle of Keraia: an archive, or the folder in it. Needs no network and no model, writes nothing, and runs nothing from the bundle.

  --json              print the answer as JSON (schema/entities/VerifyReport.json)
  --input FILE        for a check of a bibliography: the file that was checked
  --copy PATH         your own copy of something that the bundle may not carry, or a folder with such files; counts if its hash is that of
                      a missing blob
  --patience SECONDS  give up if one check needs longer than this (default 600)
  --version, --help

exit codes: 0 everything was checked and agrees; 1 something is broken; 2 nothing is broken, and something was not checked; 3 no verdict
"""
_WORKER = "--worker"
_CONTROL = {code: "\uFFFD" for code in [*range(32), 127, *range(0x80, 0xA0), 0x061C, 0x200E, 0x200F, 0x2028, 0x2029, *range(0x202A, 0x202F), *range(0x2066, 0x206A)]}
_TITLES = {0: "Everything that can be checked was checked and agrees.", 1: "BROKEN. This bundle does not hold what it says.",
           2: "NOT FULLY CHECKED. Nothing broken was found, and not everything could be checked."}


def clean(text) -> str:
    """A text from the bundle for a terminal: one line, no characters that steer it."""
    return str(text).translate(_CONTROL)


class Arguments:
    def __init__(self, given: list):
        self.json, self.input, self.copies, self.patience, self.bundle = False, None, [], 600.0, None
        rest, only_names = list(given), False
        while rest:
            word = rest.pop(0)
            if only_names or not word.startswith("--"):
                if self.bundle is not None:
                    raise Refusal("usage", "more than one bundle is named")
                self.bundle = word
            elif word == "--":
                only_names = True
            elif word == "--json":
                self.json = True
            elif word == "--online":
                raise Refusal("usage", "this verifier has no access to a network and cannot ask registries")
            elif word in ("--input", "--copy", "--patience"):
                if not rest:
                    raise Refusal("usage", f"{word} needs a value")
                self._take(word, rest.pop(0))
            else:
                raise Refusal("usage", f"unknown option {word}")
        if self.bundle is None:
            raise Refusal("usage", "no bundle is named")

    def _take(self, word: str, value: str) -> None:
        if word == "--input":
            self.input = value
        elif word == "--copy":
            self.copies.append(value)
        else:
            try:
                self.patience = float(value)
            except ValueError:
                self.patience = 0
            if not 0 < self.patience < 1e6:
                raise Refusal("usage", "--patience needs a number of seconds")


# ---- the worker: one line for each sign of life, and one with the answer

def work(given: list) -> int:
    said = [0.0]

    def tick(step, done=None) -> None:
        if done is None or time.monotonic() - said[0] > 0.2:
            said[0] = time.monotonic()
            print(json.dumps({"step": step}), flush=True)
    try:
        arguments = Arguments(given)
        verdict = verify(arguments.bundle, arguments.input, arguments.copies, tick)
        answer = {"answer": verdict.shown(), "notes": verdict.notes, "unused": verdict.unused, "text": render(verdict)}
    except Refusal as refusal:
        answer = {"answer": refusal.shown()}
    print(json.dumps(answer), flush=True)
    return 0


def _command() -> list:
    """This program again, as a module or as the archive it came in."""
    package = os.path.dirname(os.path.abspath(__file__))
    root = os.path.dirname(package)
    return [sys.executable, "-I", "-c", f"import sys; sys.path.insert(0, {root!r}); from keraia_verify.cli import work; sys.exit(work(sys.argv[2:]))", _WORKER]


def run(given: list) -> tuple:
    """The answer of a worker and what to print. A worker that dies, is silent for too long or says nonsense gives none."""
    arguments = Arguments(given)
    process = subprocess.Popen([*_command(), *given], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    heard, step, answer, errors = [time.monotonic()], ["the start"], [None], []

    def listen() -> None:
        for line in process.stdout:
            heard[0] = time.monotonic()
            try:
                message = json.loads(line)
            except ValueError:
                continue
            if "answer" in message:
                answer[0] = message
            else:
                step[0] = message.get("step", step[0])

    def drain() -> None:
        errors.append(process.stderr.read()[-2000:])
    readers = [threading.Thread(target=listen, daemon=True), threading.Thread(target=drain, daemon=True)]
    for reader in readers:
        reader.start()
    late = False
    try:
        while process.poll() is None:
            if time.monotonic() - heard[0] > arguments.patience:
                late = True
                process.kill()
            time.sleep(0.02)
    except BaseException:
        process.kill()
        raise
    for reader in readers:
        reader.join(5)
    if late:
        raise Refusal("internal", f"no sign of life for {arguments.patience:g} seconds in the step {step[0]}")
    if answer[0] is None or process.returncode != 0:
        why = (errors[0].decode("utf-8", "replace").strip().split("\n") or [""])[-1] if errors else ""
        raise Refusal("internal", f"the check ended in the step {step[0]}: {clean(why) or _signal(process.returncode)}")
    return answer[0], arguments


def _signal(code: int) -> str:
    try:
        return signal.Signals(-code).name if code < 0 else f"code {code}"
    except ValueError:
        return f"code {code}"


# ---- for people

def render(verdict: Verdict) -> str:
    answer, lines = verdict.shown(), []
    head = answer.get("head")
    lines.append(_TITLES[answer["exit"]])
    if head:
        about = head["bibliography"]["file"] if head["profile"] == "check-bib" else f"{head['document']['slug']}, {head['document']['hash']}"
        lines += ["", f"Profile    {head['profile']}" + (" (nobody has signed it)" if head["profile"] == "draft" else ""),
                  f"{'File' if head['profile'] == 'check-bib' else 'Document'}{' ' * (7 if head['profile'] == 'check-bib' else 3)}{about}",
                  f"Head       event {head['head']['seq']}, {head['head']['hash']}"]
    if "digest" in answer:
        lines.append(f"Digest     {answer['digest']}")
    lines.append("")
    for entry in answer["steps"]:
        if entry["outcome"] != "not_applicable":
            lines.append(f"  {entry['step']:<13} {entry['outcome'].replace('_', ' ')}{': ' + entry['reason'] if 'reason' in entry else ''}")
    if answer["findings"]:
        lines += ["", "Findings:"]
    for finding in answer["findings"]:
        where = [f"event {finding['seq']}" if "seq" in finding else "", finding.get("path", ""), finding.get("source", ""),
                 f"claim {finding['claim']['claim']} version {finding['claim']['version']}" if "claim" in finding else ""]
        detail = f": {finding['detail']}" if "detail" in finding else ""
        lines.append(f"  {finding['effect']:<6} {finding['step']}/{finding['code']} {', '.join(part for part in where if part)}{detail}")
    lines += [f"  ... and {entry['count']} more of {entry['step']}/{entry['code']}" for entry in answer["omitted"]]
    if answer["assurance"]:
        lines += ["", "What was promised, and how far it was checked:"]
        texts = {entry["id"]: entry["text"] for entry in head["guarantees"]["entries"]}
        lines += [f"  {entry['id']} {entry['status'].replace('_', ' ')}{' (' + ', '.join(entry['because']) + ')' if entry['because'] else ''}: {texts[entry['id']]}"
                  for entry in answer["assurance"]]
    lines += [""] + [f"  {note}" for note in verdict.notes] if verdict.notes else []
    lines += [f"  Not used, because no missing blob has its hash: {path}" for path in verdict.unused]
    if head:
        lines += ["", "What no check of a bundle says:"]
        lines += [f"  {entry['id']}: {entry['text']}" for entry in head["guarantees"]["entries"] if entry["kind"] == "non_claim"]
    lines += ["  Whoever writes a whole new history and seals it gets a bundle that passes. Compare the digest or the head with one that you kept."]
    if head and head["profile"] == "check-bib" and answer["steps"][STEPS.index("input")]["outcome"] == "not_applicable":
        lines += ["  Nothing here says that the entries are those of your file. Use --input to compare its hash."]
    return "\n".join(clean(line) for line in lines)


def main(given: list | None = None) -> int:
    given = sys.argv[1:] if given is None else given
    if "--help" in given or "-h" in given:
        print(USAGE, end="")
        return 0
    if "--version" in given:
        print(f"{NAME} {VERSION}")
        return 0
    as_json = "--json" in given
    try:
        found, _ = run(given)
        answer, text = found["answer"], found.get("text", "")
    except Refusal as refusal:
        answer, text = refusal.shown(), ""
    except KeyboardInterrupt:
        answer, text = Refusal("internal", "interrupted").shown(), ""
    except Exception as error:  # A defect of this program is no result about the bundle.
        answer, text = Refusal("internal", type(error).__name__).shown(), ""
    if as_json:
        print(json.dumps(answer, ensure_ascii=True, separators=(",", ":")))
    elif "error" in answer:
        print(f"NO VERDICT ({answer['error']['code']}): {clean(answer['error']['detail'])}", file=sys.stderr)
        if answer["error"]["code"] == "usage":
            print(USAGE, end="", file=sys.stderr)
    else:
        print(text)
    sys.stdout.flush()
    return answer["exit"]

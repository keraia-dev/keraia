-- SPDX-License-Identifier: AGPL-3.0-only
import Runner.Document
import Runner.Ledger
import Runner.Registry

/-!
Runs the model on cases from standard input, one JSON object per line: `{"id", "op", "in"}`.
Answers each with `{"id", "out"}`, or with `{"id", "error"}` if the case cannot be read, never silently.
README.md describes the operations.
-/

namespace Keraia.Runner
open Json

def ops : List (Text × Op) := ledgerOps ++ documentOps ++ registryOps

def answer (line : String) : String :=
  let fail (id : Json) (why : String) := Json.obj [(t!"id", id), (t!"error", ofText why.toList)]
  let out := match parse line.trimAscii.toString.toList with
    | none => fail .null "not a compact JSON line"
    | some case => match field case t!"id", (field case t!"op").bind text?, field case t!"in" with
      | some id, some op, some input => match ops.lookup op with
        | none => fail id "unknown operation"
        | some run => match run input with
          | none => fail id "malformed input"
          | some out => .obj [(t!"id", id), (t!"out", out)]
      | _, _, _ => fail .null "a case needs id, op and in"
  String.ofList out.encode

end Keraia.Runner

def main : IO Unit := do
  let (input, output) := (← IO.getStdin, ← IO.getStdout)
  repeat
    let line ← input.getLine
    if line.isEmpty then break
    output.putStrLn (Keraia.Runner.answer line)

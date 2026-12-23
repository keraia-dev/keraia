-- SPDX-License-Identifier: AGPL-3.0-only
import Keraia.Model.Ledger
import Runner.Fields
import Runner.Sha256

namespace Keraia.Runner
open Json

def sha256Op : Op := fun i => return .str (sha256 (← bytes? (← field i t!"bytes")))

/-- `null` where the kernel throws. -/
def jcsOp : Op := fun i => return ((← field i t!"value").jcs.map .str).getD .null

/-- The schema is not modelled; this one only decides whether stubs are allowed. -/
def schemaOf (stubs : Bool) (line : Json) : Bool := stubs || (field line t!"redacted").isNone

def readOp : Op := fun i => do
  let file ← bytes? (← field i t!"file")
  let stubs ← bool? (← field i t!"stubs")
  match Ledger.read sha256 (schemaOf stubs) file with
  | none => return .obj [(t!"ok", .bool false)]
  | some xs => return .obj [(t!"ok", .bool true), (t!"count", .int xs.length), (t!"head", ((Ledger.head xs).map .str).getD .null)]

def command? (j : Json) : Option Ledger.Command := return {
  key := ← text? (← field j t!"key"), fingerprint := ← text? (← field j t!"fingerprint"), index := ← nat? (← field j t!"index"), count := ← nat? (← field j t!"count") }

/-- Writes the whole ledger from what happened alone. Whoever hands over an event need not sort its keys. -/
def sealOp : Op := fun i => do
  let events ← listOf (fun e => do
    let part (key : Text) := (field e key).map sortKeys
    return { type := ← text? (← field e t!"type"), doc := ← optional text? e t!"doc", event := {
      actor := ← part t!"actor", command := ← optional command? e t!"command", data := ← part t!"data", id := ← part t!"id", session := part t!"session", ts := ← part t!"ts" } : Ledger.Draft }) i t!"events"
  return ofBytes (Ledger.write (Ledger.sealAll sha256 0 (Ledger.genesis sha256) events))

def redactOp : Op := fun i => do
  let file ← bytes? (← field i t!"file")
  let hidden ← (← list? (← field i t!"hidden")).mapM nat?
  let xs ← Ledger.read sha256 (schemaOf false) file
  return ofBytes (Ledger.write (Ledger.redactWhere sha256 (hidden.contains ·.seq) xs))

def ledgerOps : List (Text × Op) := [
  (t!"sha256", sha256Op), (t!"jcs", jcsOp), (t!"ledger.read", readOp), (t!"ledger.seal", sealOp), (t!"ledger.redact", redactOp)]

end Keraia.Runner

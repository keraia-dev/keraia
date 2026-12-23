-- SPDX-License-Identifier: AGPL-3.0-only
import Keraia.Model.Json

/-! Reading the fields of a case. Whatever has another shape than expected gives `none`, and the runner reports it. -/

namespace Keraia.Runner
open Json

def field (j : Json) (key : Text) : Option Json := match j with
  | .obj ms => ms.lookup key
  | _ => none

def text? : Json → Option Text | .str s => some s | _ => none
def bool? : Json → Option Bool | .bool b => some b | _ => none
def nat? : Json → Option Nat | .int (.ofNat n) => some n | _ => none
def list? : Json → Option (List Json) | .arr xs => some xs | _ => none

def bytes? (j : Json) : Option ByteArray := do go (← text? j) .empty
where
  go : Text → ByteArray → Option ByteArray
    | [], out => some out
    | a :: b :: r, out => do go r (out.push (16 * (← hexValue a) + (← hexValue b)).toUInt8)
    | _, _ => none

def ofText (t : Text) : Json := .str t
def ofBytes (b : ByteArray) : Json := .str (b.toList.flatMap fun x => [Nat.digitChar (x.toNat / 16), Nat.digitChar (x.toNat % 16)])

abbrev Op := Json → Option Json

/-- One of a few words. -/
def word? {α : Type} (words : List (Text × α)) (j : Json) : Option α := do words.lookup (← text? j)

/-- An absent or empty field is `none`; one that is there has to be readable. -/
def optional {α : Type} (read : Json → Option α) (j : Json) (key : Text) : Option (Option α) :=
  match field j key with
  | none | some .null => some none
  | some x => some <$> read x

def listOf {α : Type} (read : Json → Option α) (j : Json) (key : Text) : Option (List α) := do (← list? (← field j key)).mapM read

/-- The fields that are there. -/
def object (fields : List (Text × Option Json)) : Json := .obj (fields.filterMap fun (key, x) => x.map (key, ·))

end Keraia.Runner

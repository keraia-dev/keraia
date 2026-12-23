-- SPDX-License-Identifier: AGPL-3.0-only
import Keraia.Model.Text

/-!
Finding the place an anchor points at: `locate` of `packages/kernel/src/document/anchor.ts`.

Not modelled: NFC (stored texts are NFC already, and the anchor is taken as NFC), and the rule about
cuts inside words, which needs Unicode tables. That rule is the parameter `inside`; it only refuses.
-/

namespace Keraia.Anchor

/-- The property White_Space of Unicode, as the kernel spells it out. -/
def whitespace : List Nat :=
  [0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x20, 0x85, 0xA0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200A,
   0x2028, 0x2029, 0x202F, 0x205F, 0x3000]

def isSpace (c : Char) : Bool := whitespace.contains c.toNat

/-- Every run of whitespace as one space, and the offset at which each character that is left began.
`start` is the offset of the text, `after` tells whether whitespace came right before it. -/
def collapse (start : Nat) (after : Bool) : Text → List (Char × Nat)
  | [] => []
  | c :: r =>
    if isSpace c then
      if after then collapse (start + 1) true r else (' ', start) :: collapse (start + 1) true r
    else (c, start) :: collapse (start + 1) false r

/-- Text up to the kind and amount of whitespace. -/
def folded (t : Text) : Text := (collapse 0 false t).map Prod.fst

/-- The form in which anchors are compared: folded, without whitespace at the ends. -/
def tidy (t : Text) : Text := ((folded t).dropWhile isSpace).reverse.dropWhile isSpace |>.reverse

/-- A half-open range of offsets, in code points. -/
structure Span where
  start : Nat
  stop : Nat
deriving DecidableEq

def slice (t : Text) (s : Span) : Text := (t.drop s.start).take (s.stop - s.start)

inductive Anchor where
  | exact (part : Text)
  /-- From the first part to the end of the second. -/
  | range (first last : Text)
deriving DecidableEq

inductive Reason where | tooShort | notFound | ambiguous | splitsWord
deriving DecidableEq

/-- Every position from `after` on where `part` begins, overlapping ones included. -/
def occurrences (chars part : Text) (after : Nat := 0) : List Nat :=
  (List.range (chars.length + 1 - part.length)).filter fun i => after ≤ i && part.isPrefixOf (chars.drop i)

def tooShort (part : Text) : Bool := part.length < 15 && part.count ' ' < 2

/-- The offsets of `length` folded characters from position `i` on. -/
def spanAt (places : List (Char × Nat)) (i length : Nat) : Option Span := do
  let (_, start) ← places[i]?
  let (_, last) ← places[i + length - 1]?
  return ⟨start, last + 1⟩

def locate (inside : Nat → Bool) (text : Text) (anchor : Anchor) : Except Reason Span :=
  let (first, last) := match anchor with
    | .exact part => (tidy part, none)
    | .range a b => (tidy a, some (tidy b))
  if tooShort first || last.any tooShort then .error .tooShort else
  let places := collapse 0 false text
  let chars := places.map Prod.fst
  match occurrences chars first with
  | [] => .error .notFound
  | _ :: _ :: _ => .error .ambiguous
  | [i] =>
    match spanAt places i first.length, last with
    | none, _ => .error .notFound
    | some head, none => if inside head.start || inside head.stop then .error .splitsWord else .ok head
    | some head, some last =>
      match occurrences chars last (i + first.length) with
      | [] => .error .notFound
      | j :: _ => match spanAt places j last.length with
        | none => .error .notFound
        | some tail =>
          if inside tail.start || inside head.start || inside tail.stop || inside head.stop then .error .splitsWord
          else .ok ⟨head.start, tail.stop⟩

/-- Whether words could be what an anchor points at, as far as that can be told without the text: `agrees` of `derive.ts`. -/
def agrees (words : Text) : Anchor → Bool
  | .exact part => tidy words = tidy part
  | .range first last => (tidy first).isPrefixOf (tidy words) && (tidy last).isSuffixOf (tidy words)

end Keraia.Anchor

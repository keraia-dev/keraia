-- SPDX-License-Identifier: AGPL-3.0-only
import Keraia.Model.Text

/-!
Canonical JSON (RFC 8785) for the subset the ledger allows: integers only, and no lone surrogates,
because a Lean `Char` is a Unicode scalar value. Mirrors `packages/kernel/src/core/jcs.ts`.
-/

namespace Keraia

inductive Json where
  | null
  | bool (b : Bool)
  | int (i : Int)
  | str (s : Text)
  | arr (xs : List Json)
  | obj (ms : List (Text × Json))

namespace Json

/-! ## Writing -/

def escapeChar (c : Char) : Text :=
  if c = '"' then ['\\', '"']
  else if c = '\\' then ['\\', '\\']
  else if c = '\x08' then ['\\', 'b']
  else if c = '\t' then ['\\', 't']
  else if c = '\n' then ['\\', 'n']
  else if c = '\x0c' then ['\\', 'f']
  else if c = '\r' then ['\\', 'r']
  else if c.toNat < 0x20 then ['\\', 'u', '0', '0', Nat.digitChar (c.toNat / 16), Nat.digitChar (c.toNat % 16)]
  else [c]

def quote (s : Text) : Text := '"' :: (s.flatMap escapeChar ++ ['"'])

def encodeInt : Int → Text
  | .ofNat n => Nat.toDigits 10 n
  | .negSucc n => '-' :: Nat.toDigits 10 (n + 1)

mutual
/-- The text of a value, with the members of objects in the given order. -/
def encode : Json → Text
  | null => t!"null"
  | bool true => t!"true"
  | bool false => t!"false"
  | int i => encodeInt i
  | str s => quote s
  | arr [] => ['[', ']']
  | arr (x :: xs) => '[' :: (encode x ++ encodeItems xs)
  | obj [] => ['{', '}']
  | obj ((k, v) :: ms) => '{' :: (quote k ++ ':' :: (encode v ++ encodeMembers ms))

/-- Everything after an item of an array, the closing bracket included. -/
def encodeItems : List Json → Text
  | [] => [']']
  | x :: xs => ',' :: (encode x ++ encodeItems xs)

/-- Everything after a member of an object, the closing brace included. -/
def encodeMembers : List (Text × Json) → Text
  | [] => ['}']
  | (k, v) :: ms => ',' :: (quote k ++ ':' :: (encode v ++ encodeMembers ms))
end

/-! ## Canonical values -/

def utf16 (c : Char) : List Nat :=
  if c.toNat < 0x10000 then [c.toNat] else [0xD800 + (c.toNat - 0x10000) / 0x400, 0xDC00 + (c.toNat - 0x10000) % 0x400]

/-- RFC 8785 orders keys by UTF-16 code units, which is not the order of code points. -/
def keyLt (a b : Text) : Bool := decide (a.flatMap utf16 < b.flatMap utf16)

def maxSafe : Nat := 2 ^ 53 - 1

mutual
/-- Keys strictly ascending, so also without duplicates, and integers that every language prints the same. -/
def canonical : Json → Bool
  | int i => i.natAbs ≤ maxSafe
  | arr xs => canonicalItems xs
  | obj ms => canonicalMembers none ms
  | _ => true

def canonicalItems : List Json → Bool
  | [] => true
  | x :: xs => canonical x && canonicalItems xs

def canonicalMembers : Option Text → List (Text × Json) → Bool
  | _, [] => true
  | before, (k, v) :: ms => before.all (keyLt · k) && canonical v && canonicalMembers (some k) ms
end

def insertMember (k : Text) (v : Json) : List (Text × Json) → List (Text × Json)
  | [] => [(k, v)]
  | (k', v') :: ms => if keyLt k' k then (k', v') :: insertMember k v ms else (k, v) :: (k', v') :: ms

mutual
/-- The same value with the members of every object in canonical order. -/
def sortKeys : Json → Json
  | arr xs => arr (sortItems xs)
  | obj ms => obj (sortMembers ms)
  | v => v

def sortItems : List Json → List Json
  | [] => []
  | x :: xs => sortKeys x :: sortItems xs

def sortMembers : List (Text × Json) → List (Text × Json)
  | [] => []
  | (k, v) :: ms => insertMember k (sortKeys v) (sortMembers ms)
end

/-- What `jcs` of the kernel returns; `none` where it throws. -/
def jcs (v : Json) : Option Text :=
  let sorted := sortKeys v
  if canonical sorted then some (encode sorted) else none

/-! ## Reading

Only texts without whitespace are read: the ledger accepts nothing else. The reader does not check
that a text is canonical; whoever needs that writes the value again and compares. -/

def hexValue (c : Char) : Option Nat :=
  if '0' ≤ c ∧ c ≤ '9' then some (c.toNat - 48) else if 'a' ≤ c ∧ c ≤ 'f' then some (c.toNat - 87) else none

/-- The rest of a string after its opening quotation mark, and the text after the closing one. -/
def parseString : Text → Option (Text × Text)
  | [] => none
  | '"' :: r => some ([], r)
  | '\\' :: '"' :: r => push '"' (parseString r)
  | '\\' :: '\\' :: r => push '\\' (parseString r)
  | '\\' :: 'b' :: r => push '\x08' (parseString r)
  | '\\' :: 't' :: r => push '\t' (parseString r)
  | '\\' :: 'n' :: r => push '\n' (parseString r)
  | '\\' :: 'f' :: r => push '\x0c' (parseString r)
  | '\\' :: 'r' :: r => push '\r' (parseString r)
  | '\\' :: 'u' :: '0' :: '0' :: a :: b :: r =>
    match hexValue a, hexValue b with
    | some x, some y => push (Char.ofNat (16 * x + y)) (parseString r)
    | _, _ => none
  | '\\' :: _ => none
  | c :: r => if c.toNat < 0x20 then none else push c (parseString r)
where
  push (c : Char) : Option (Text × Text) → Option (Text × Text)
    | some (s, r) => some (c :: s, r)
    | none => none

def parseInt : Text → Option (Json × Text)
  | '-' :: r => number r fun n => -(n : Int)
  | r => number r fun n => n
where
  number (r : Text) (sign : Nat → Int) : Option (Json × Text) :=
    let digits := r.takeWhile Char.isDigit
    if digits.isEmpty then none else some (.int (sign (Nat.ofDigitChars 10 digits 0)), r.dropWhile Char.isDigit)

mutual
/-- Reads one value; `fuel` bounds the recursion, and the length of the text is always enough. -/
def parseValue : (fuel : Nat) → Text → Option (Json × Text)
  | 0, _ | _, [] => none
  | fuel + 1, c :: r =>
    if c = '-' ∨ c.isDigit then parseInt (c :: r)
    else if c = '"' then (parseString r).map fun (s, r) => (.str s, r)
    else if c = '[' then
      match r with
      | ']' :: r => some (.arr [], r)
      | r => do
        let (x, r) ← parseValue fuel r
        let (xs, r) ← parseItems fuel r
        return (.arr (x :: xs), r)
    else if c = '{' then
      match r with
      | '}' :: r => some (.obj [], r)
      | r => do
        let (m, r) ← parseMember fuel r
        let (ms, r) ← parseMembers fuel r
        return (.obj (m :: ms), r)
    else match c, r with
      | 'n', 'u' :: 'l' :: 'l' :: r => some (.null, r)
      | 't', 'r' :: 'u' :: 'e' :: r => some (.bool true, r)
      | 'f', 'a' :: 'l' :: 's' :: 'e' :: r => some (.bool false, r)
      | _, _ => none

def parseItems : (fuel : Nat) → Text → Option (List Json × Text)
  | fuel + 1, ',' :: r => do
    let (x, r) ← parseValue fuel r
    let (xs, r) ← parseItems fuel r
    return (x :: xs, r)
  | _ + 1, ']' :: r => some ([], r)
  | _, _ => none

def parseMember : (fuel : Nat) → Text → Option ((Text × Json) × Text)
  | fuel + 1, '"' :: r => do
    let (k, r) ← parseString r
    match r with
    | ':' :: r =>
      let (v, r) ← parseValue fuel r
      return ((k, v), r)
    | _ => none
  | _, _ => none

def parseMembers : (fuel : Nat) → Text → Option (List (Text × Json) × Text)
  | fuel + 1, ',' :: r => do
    let (m, r) ← parseMember fuel r
    let (ms, r) ← parseMembers fuel r
    return (m :: ms, r)
  | _ + 1, '}' :: r => some ([], r)
  | _, _ => none
end

def parse (s : Text) : Option Json :=
  match parseValue (s.length + 1) s with
  | some (v, []) => some v
  | _ => none

end Json
end Keraia

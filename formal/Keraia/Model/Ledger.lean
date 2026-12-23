-- SPDX-License-Identifier: AGPL-3.0-only
import Keraia.Model.Json

/-!
The hash-chained ledger: `events.jsonl` as `readChain` of `packages/kernel/src/core/chain.ts` reads it.

The hash function is a parameter, and theorems are about every function: nothing here may assume
that SHA-256 has no collisions. So is the schema: `events.ts` only makes the reader stricter.
-/

namespace Keraia.Ledger

abbrev Hash := ByteArray → Text

/-- The caller's command that a batch of events carries out: this is number `index` of `count` events. -/
structure Command where
  key : Text
  fingerprint : Text
  index : Nat
  count : Nat

/-- What happened: the part of an event that a stub hides. -/
structure Event where
  actor : Json
  command : Option Command
  data : Json
  id : Json
  /-- Absent for events of the project. -/
  session : Option Json
  ts : Json

inductive Content where
  | event (e : Event)
  /-- A redacted event: only the digest of its content is left. -/
  | stub (body : Text)

/-- One line of the ledger. All but the content is public and stays in a stub. -/
structure Item where
  seq : Nat
  prev : Text
  type : Text
  /-- The document the event belongs to, if to one. -/
  doc : Option Text
  hash : Text
  content : Content

/-! ## The two levels of the hash -/

def Command.json (c : Command) : Json := .obj [(t!"count", .int c.count), (t!"fingerprint", .str c.fingerprint), (t!"index", .int c.index), (t!"key", .str c.key)]

/-- A member that is written only if it is there. -/
def member (key : Text) (x : Option Json) : List (Text × Json) := (x.map fun v => (key, v)).toList

/-- The object whose digest is `body`. -/
def Event.json (e : Event) : Json :=
  .obj ((t!"actor", e.actor) :: member t!"command" (e.command.map Command.json) ++ [(t!"data", e.data), (t!"id", e.id)] ++ member t!"session" e.session ++ [(t!"ts", e.ts)])

def docJson (doc : Option Text) : Json := (doc.map .str).getD .null

/-- The object whose digest is `hash`: the public header with `body` in it. -/
def linkJson (seq : Nat) (prev type : Text) (doc : Option Text) (body : Text) : Json :=
  .obj [(t!"body", .str body), (t!"doc", docJson doc), (t!"prev", .str prev), (t!"seq", .int seq), (t!"type", .str type), (t!"v", .int 1)]

def Event.bytes (e : Event) : ByteArray := utf8 e.json.encode

def bodyDigest (H : Hash) : Content → Text
  | .event e => H e.bytes
  | .stub body => body

def Item.linkBytes (H : Hash) (x : Item) : ByteArray := utf8 (linkJson x.seq x.prev x.type x.doc (bodyDigest H x.content)).encode

/-- `prev` of the first event. -/
def genesis (H : Hash) : Text := H (utf8 t!"keraia:ledger:v1")

/-! ## Lines -/

def Item.json (x : Item) : Json :=
  match x.content with
  | .event e => .obj ((t!"actor", e.actor) :: member t!"command" (e.command.map Command.json)
      ++ [(t!"data", e.data), (t!"doc", docJson x.doc), (t!"hash", .str x.hash), (t!"id", e.id), (t!"prev", .str x.prev), (t!"seq", .int x.seq)]
      ++ member t!"session" e.session ++ [(t!"ts", e.ts), (t!"type", .str x.type), (t!"v", .int 1)])
  | .stub body => .obj [(t!"body", .str body), (t!"doc", docJson x.doc), (t!"hash", .str x.hash), (t!"prev", .str x.prev), (t!"redacted", .bool true), (t!"seq", .int x.seq),
      (t!"type", .str x.type), (t!"v", .int 1)]

def Command.ofJson : Json → Option Command
  | .obj [(_, .int (.ofNat count)), (_, .str fingerprint), (_, .int (.ofNat index)), (_, .str key)] => some { key, fingerprint, index, count }
  | _ => none

/-- Takes the fields out of a line. It overlooks what it does not expect; `readItem` notices, because it writes the line again. -/
def Item.ofJson : Json → Option Item
  | .obj ms => do
    let .str prev ← ms.lookup t!"prev" | none
    let .str hash ← ms.lookup t!"hash" | none
    let .str type ← ms.lookup t!"type" | none
    let .int (.ofNat seq) ← ms.lookup t!"seq" | none
    let doc := match ms.lookup t!"doc" with | some (.str doc) => some doc | _ => none
    match ms.lookup t!"redacted" with
    | some _ =>
      let .str body ← ms.lookup t!"body" | none
      return { seq, prev, type, doc, hash, content := .stub body }
    | none =>
      let command := (ms.lookup t!"command").bind Command.ofJson
      let event := { actor := ← ms.lookup t!"actor", command, data := ← ms.lookup t!"data", id := ← ms.lookup t!"id", session := ms.lookup t!"session", ts := ← ms.lookup t!"ts" }
      return { seq, prev, type, doc, hash, content := .event event }
  | _ => none

/-- A line is read only if it is exactly what the ledger would have written. -/
def readItem (line : Text) : Option Item := do
  let x ← Item.ofJson (← Json.parse line)
  if x.json.canonical && x.json.encode == line then some x else none

/-! ## Files -/

/-- One item continues the chain. -/
def continues (H : Hash) (schema : Json → Bool) (seq : Nat) (prev : Text) (x : Item) : Bool :=
  schema x.json && x.seq == seq && x.prev == prev && x.hash == H (x.linkBytes H)

def readItems (H : Hash) (schema : Json → Bool) : (seq : Nat) → (prev : Text) → List Text → Option (List Item)
  | _, _, [] => some []
  | seq, prev, line :: lines => do
    let x ← readItem line
    if continues H schema seq prev x then
      let xs ← readItems H schema (seq + 1) x.hash lines
      return x :: xs
    else none

/-- The events that one command wrote, from `start` to before `stop`. An event without a command is a batch of its own. -/
structure Batch where
  start : Nat
  stop : Nat
  command : Option (Text × Text)
deriving DecidableEq

/-- The batch an item belongs to. Events of a command follow each other without a gap. A stub hides its command,
so nothing is known of it, but the visible events have to leave room for the hidden ones. -/
def follow (b : Batch) (x : Item) : Option Batch :=
  match x.content with
  | .stub _ => some b
  | .event e => match e.command with
    | none => if b.stop ≤ x.seq then some ⟨x.seq, x.seq + 1, none⟩ else none
    | some c =>
      let next : Batch := ⟨x.seq - c.index, x.seq - c.index + c.count, some (c.key, c.fingerprint)⟩
      if c.index ≤ x.seq ∧ x.seq < next.stop ∧ (next = b ∨ b.stop ≤ next.start) then some next else none

/-- Every command is there as a whole. -/
def whole (xs : List Item) : Bool := (xs.foldlM follow ⟨0, 0, none⟩).any (·.stop ≤ xs.length)

/-- The complete lines of a text, and what follows the last line feed. -/
def splitLines : Text → List Text × Text
  | [] => ([], [])
  | c :: r =>
    let (lines, rest) := splitLines r
    if c = '\n' then ([] :: lines, rest)
    else match lines with
      | [] => ([], c :: rest)
      | line :: lines => ((c :: line) :: lines, rest)

/-- Reads a whole ledger or refuses it. -/
def read (H : Hash) (schema : Json → Bool) (file : ByteArray) : Option (List Item) := do
  let text ← String.fromUTF8? file
  let (lines, rest) := splitLines text.toList
  if lines.isEmpty || !rest.isEmpty then none else
  let xs ← readItems H schema 0 (genesis H) lines
  if whole xs then some xs else none

/-- What `head.json` keeps: the hash of the last line. -/
def head (xs : List Item) : Option Text := xs.getLast?.map Item.hash

/-! ## Writing -/

/-- An event before it has a place in the chain. -/
structure Draft where
  type : Text
  doc : Option Text
  event : Event

/-- Seals events one after another, as `append` does. -/
def sealAll (H : Hash) : (seq : Nat) → (prev : Text) → List Draft → List Item
  | _, _, [] => []
  | seq, prev, ⟨type, doc, e⟩ :: es =>
    let x : Item := { seq, prev, type, doc, hash := H (utf8 (linkJson seq prev type doc (H e.bytes)).encode), content := .event e }
    x :: sealAll H (seq + 1) x.hash es

def redact (H : Hash) (x : Item) : Item := { x with content := .stub (bodyDigest H x.content) }

/-- Replaces the events that `hidden` selects by stubs. -/
def redactWhere (H : Hash) (hidden : Item → Bool) (xs : List Item) : List Item := xs.map fun x => if hidden x then redact H x else x

def write (xs : List Item) : ByteArray := utf8 (xs.flatMap fun x => x.json.encode ++ ['\n'])

/-! ## What the theorems speak about -/

/-- Every byte string that is hashed when these items are checked. -/
def hashed (H : Hash) (xs : List Item) : List ByteArray :=
  xs.flatMap fun x => x.linkBytes H :: match x.content with | .event e => [e.bytes] | .stub _ => []

/-- Two different strings with one digest, both hashed while the two ledgers were checked: not just
"somewhere", which would be true of every hash function and say nothing. -/
def Collision (H : Hash) (xs ys : List Item) : Prop := ∃ s ∈ hashed H xs, ∃ t ∈ hashed H ys, s ≠ t ∧ H s = H t

/-- The same event. Where one side is a stub, it stands for exactly the event of the other side. -/
def Same (H : Hash) (x y : Item) : Prop :=
  redact H x = redact H y ∧ ∀ e e', x.content = .event e → y.content = .event e' → e = e'

def Item.isStub (x : Item) : Bool := match x.content with | .stub _ => true | .event _ => false

end Keraia.Ledger

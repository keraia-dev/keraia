-- SPDX-License-Identifier: AGPL-3.0-only
import Keraia.Model.Anchor
import Keraia.Model.History

/-!
From a line of the claim channel to the evidence of a claim, and back: `deriveClaim` and `spanProblem` of
`packages/kernel/src/document/derive.ts`, `sameContent` and `anchorProblem` of `checks.ts`, and what
`replay.ts` makes of them, on a ledger reduced to the events that matter for it.

Not modelled: the parser of lines (`cm.ts`), headings, premises (their labels are in `Model/Label.lean`),
markers that insert a number (`value.ts`), how a text is divided into fragments (`segment.ts`), and what a whole sentence is
(`whole.ts`): the last is given, like the places where a cut splits a word. Nor is it modelled that nothing is quoted from the
record of a registry, and that nothing may stand around a quotation.
-/

namespace Keraia.Claim
open Anchor (Span slice)
open History (Parent Place Sessions Sees sees)

/-! ## The ledger -/

/-- What a handle stands for. Handles are the only names of sources a model ever gets. -/
inductive Target where
  | fragment (id : Text)
  | search (id : Text)
  | other
deriving DecidableEq

/-- A range of a text that was taken from the stored bytes of a source. `snapshot` and `text` are digests. -/
structure Fragment where
  /-- The work that a citation names. -/
  source : Text
  snapshot : Text
  text : Text
  span : Span
  /-- Where the table stands that defines the fragment. Only what was recorded before counts for it: the same bytes can be stored again later as another work. -/
  seq : Nat

/-- A citation or a quotation in a line. -/
structure Marker where
  handle : Text
  anchor : Option Anchor.Anchor
  /-- Whether the words of the source are put into the sentence. -/
  quotes : Bool

structure Line where
  markers : List Marker
  traces : List Text

/-- What the ledger keeps of a marker. -/
structure Evidence where
  fragment : Text
  anchor : Option Anchor.Anchor
  quotes : Bool
  /-- The place in the stored text. -/
  span : Option Span
  quote : Option Text
deriving DecidableEq

/-- Where a search went, and which of these places answered. -/
structure Search where
  registries : List Text
  answered : List Text

inductive Event where
  | branched (parent : Parent)
  | started (continues : Option Parent)
  | issued (handle : Text) (target : Target)
  | search (id : Text) (search : Search)
  /-- The bytes of a source were stored. -/
  | stored (snapshot source : Text)
  /-- A text was taken from these bytes. -/
  | extracted (snapshot text : Text)
  /-- The text was divided into fragments; the table holds their IDs and places. -/
  | segmented (snapshot text : Text) (table : List (Text × Span))
  /-- `traces` names the searches behind the handles of the line. -/
  | claim (line : Line) (evidence : List Evidence) (traces : List Text)
  | other

/-- The position of an entry in the ledger is its `seq`. -/
structure Entry where
  session : Option Text
  event : Event

abbrev Ledger := List Entry

/-! ## What it says -/

def sessions (l : Ledger) : Sessions :=
  l.foldl (init := []) fun known e => match e.session, e.event with
    | some s, .branched p => (s, some p) :: known
    | some s, .started continues => (s, (known.lookup s).join <|> continues) :: known
    | _, _ => known

structure Issue where
  place : Place
  target : Target

def issues (l : Ledger) (handle : Text) : List Issue :=
  l.zipIdx.filterMap fun (e, seq) => match e.event with
    | .issued h target => if h = handle then some ⟨⟨seq, e.session⟩, target⟩ else none
    | _ => none

/-- No handle stands for two things. The kernel does not open a ledger where one does. -/
def consistent (l : Ledger) : Bool :=
  l.all fun e => match e.event with
    | .issued h target => (issues l h).all (·.target = target)
    | _ => true

/-- What a handle stands for, and whether this history issued it before `seq`. -/
def resolve (l : Ledger) (viewer handle : Text) (seq : Nat) : Option (Target × Bool) :=
  match issues l handle with
  | [] => none
  | first :: rest => some (first.target, (first :: rest).any fun i => i.place.seq < seq && sees (sessions l) viewer i.place)

/-- What the last entry that tells something tells, and where it stands. -/
def last? {α : Type} (l : Ledger) (tells : Event → Option α) : Option (Nat × α) := l.zipIdx.reverse.findSome? fun (e, n) => (tells e.event).map (n, ·)

/-- What the first entry that tells something tells, and where it stands. -/
def first? {α : Type} (l : Ledger) (tells : Event → Option α) : Option (Nat × α) := l.zipIdx.findSome? fun (e, n) => (tells e.event).map (n, ·)

/-- The work that these bytes were stored as. -/
def source? (l : Ledger) (snapshot : Text) : Option Text := (last? l fun | .stored s source => if s = snapshot then some source else none | _ => none).map Prod.snd

def isExtracted (l : Ledger) (snapshot text : Text) : Bool := l.any fun e => match e.event with | .extracted s t => s = snapshot ∧ t = text | _ => false

/-- The place that the last table gives to the fragment. A table of bytes that nobody had stored says nothing. -/
def fragment? (l : Ledger) (id : Text) : Option Fragment :=
  l.zipIdx.reverse.findSome? fun (e, seq) => match e.event with
    | .segmented snapshot text table => (table.reverse.lookup id).bind fun span => (source? (l.take seq) snapshot).map ({ source := ·, snapshot, text, span, seq })
    | _ => none

/-- Of several searches with one ID the first counts: a later one cannot change what a claim rests on. -/
def search? (l : Ledger) (id : Text) : Option (Nat × Search) :=
  first? l fun
    | .search i s => if i = id then some s else none
    | _ => none

/-- The text behind a digest, if it is at hand. `read` looks into the store, and a text that no extraction names cannot be found there. -/
def textOf (read : Text → Option Text) (l : Ledger) (digest : Text) : Option Text :=
  if l.any fun e => match e.event with | .extracted _ text => text = digest | _ => false then read digest else none

/-! ## The derivation -/

inductive Refusal where
  | unknownHandle | wrongKind | notReadBefore | webTrace | unansweredTrace
  | inconsistent
deriving DecidableEq

def handleProblem (l : Ledger) (viewer : Text) (seq : Nat) : Text × Bool → Option Refusal
  | (handle, source) => match resolve l viewer handle seq with
    | none => some .unknownHandle
    | some (.fragment id, read) => if !source then some .wrongKind else if !read then some .notReadBefore else if !(fragment? l id).any (·.seq < seq) then some .unknownHandle else none
    | some (.search id, read) => if source then some .wrongKind else if !read then some .notReadBefore else if !(search? l id).any (·.1 < seq) then some .unknownHandle else none
    | some (.other, _) => some .wrongKind

def searchOf (l : Ledger) (viewer : Text) (seq : Nat) (handle : Text) : Option (Text × Search) :=
  match resolve l viewer handle seq with
  | some (.search id, _) => (search? l id).map fun (_, s) => (id, s)
  | _ => none

/-- Search engines of the web are named `web:…`. -/
def web (registry : Text) : Bool := t!"web:".isPrefixOf registry
def Search.web (s : Search) : Bool := s.registries.any Claim.web

/-- "Nothing was found" can be said of registries only, because a web search does not say what it covers, and only if one of them answered. -/
def traceProblems (l : Ledger) (viewer : Text) (seq : Nat) (traces : List Text) : List Refusal :=
  let searches := traces.filterMap (searchOf l viewer seq)
  (searches.filterMap fun (_, s) => if s.web then some .webTrace else none) ++ searches.filterMap fun (_, s) => if !s.web && s.answered.isEmpty then some .unansweredTrace else none

/-- Every handle of the line once, and whether it has to stand for a fragment. -/
def Line.handles (line : Line) : List (Text × Bool) := (line.markers.map (·.handle, true) ++ line.traces.map (·, false)).eraseDups

/-- Why a marker with an anchor has no place: the anchor does not fit, a quotation is not made of whole sentences, or the text is not at hand. -/
inductive Unplaced where
  | misfit (why : Anchor.Reason)
  | cut
  | noText
deriving DecidableEq

/-- `inside` is the rule about cuts inside words, by fragment, and `whole` the one that says which places in a fragment are whole sentences. Words are
kept for every anchor; only those of a quotation are put into the text, so only these have to be whole sentences. -/
def bind (read : Text → Option Text) (inside : Text → Nat → Bool) (whole : Text → Span → Bool) (l : Ledger) (viewer : Text) (seq : Nat) (m : Marker) : Option (Evidence × Option Unplaced) :=
  match resolve l viewer m.handle seq with
  | some (.fragment id, _) => (fragment? l id).map fun f =>
    let plain : Evidence := { fragment := id, anchor := m.anchor, quotes := m.quotes, span := none, quote := none }
    match m.anchor, textOf read (l.take f.seq) f.text with
    | none, _ => (plain, none)
    | some _, none => (plain, some .noText)
    | some a, some text => match Anchor.locate (inside id) (slice text f.span) a with
      | .error why => (plain, some (.misfit why))
      | .ok s =>
        if m.quotes && !whole id s then (plain, some .cut)
        else ({ plain with span := some ⟨f.span.start + s.start, f.span.start + s.stop⟩, quote := some (slice (slice text f.span) s) }, none)
  | _ => none

structure Derived where
  /-- For each marker its evidence, and why it has no place although it should. -/
  evidence : List (Evidence × Option Unplaced)
  traces : List Text

def derive (read : Text → Option Text) (inside : Text → Nat → Bool) (whole : Text → Span → Bool) (l : Ledger) (seq : Nat) (viewer : Text) (line : Line) : Except (List Refusal) Derived :=
  if !consistent l then .error [.inconsistent] else
  match line.handles.filterMap (handleProblem l viewer seq) ++ traceProblems l viewer seq line.traces with
  | [] => match line.markers.mapM (bind read inside whole l viewer seq), line.traces.mapM (searchOf l viewer seq) with
    | some evidence, some searches => .ok { evidence, traces := searches.map Prod.fst }
    | _, _ => .error [.unknownHandle]
  | refusals => .error refusals

/-! ## Checking what was recorded -/

/-- What can be said about a place and its words without the text: the place is in the fragment, the words are as long as it,
and they are what the anchor asks for. -/
def fits (l : Ledger) (e : Evidence) : Bool :=
  match e.anchor, e.span, fragment? l e.fragment with
  | some a, some s, some f => decide (f.span.start ≤ s.start ∧ s.start < s.stop ∧ s.stop ≤ f.span.stop) && e.quote.isSome &&
      e.quote.all fun words => words.length = s.stop - s.start && Anchor.agrees words a
  | none, none, _ => e.quote.isNone
  | _, _, _ => false

/-- Whether a recorded piece of evidence is the one that follows from its marker. If the text is not at hand, the place
and the words cannot follow, and are only compared with everything else. -/
def holds (l : Ledger) (recorded : Evidence) : Evidence × Option Unplaced → Bool
  | (derived, none) => recorded = derived
  | (derived, some .noText) => { recorded with span := none, quote := none } = derived && fits l recorded
  | (_, some (.misfit _)) | (_, some .cut) => false

/-- What `verify` repeats for the entry at `seq`, from what stood before it. -/
def entryHolds (read : Text → Option Text) (inside : Text → Nat → Bool) (whole : Text → Span → Bool) (before : Ledger) (seq : Nat) (e : Entry) : Bool :=
  match e.event, e.session with
  | .segmented snapshot text _, _ => (source? before snapshot).isSome && isExtracted before snapshot text
  | .claim line evidence traces, some viewer => match derive read inside whole before seq viewer line with
    | .ok d => d.traces = traces && d.evidence.length = evidence.length && (evidence.zip d.evidence).all fun (recorded, derived) => holds before recorded derived
    | .error _ => false
  -- without a session a claim has no history, and nothing was read before it
  | .claim .., none => false
  | _, _ => true

/-- Something can only be found again in a text that is not at hand: a table of fragments, or the place of an anchor. `verify` has to say so. -/
def isOpen (read : Text → Option Text) (before : Ledger) (e : Entry) : Bool :=
  match e.event with
  | .segmented _ text _ => (textOf read before text).isNone
  | .claim _ evidence _ => evidence.any fun x => x.anchor.isSome && (fragment? before x.fragment).any fun f => (textOf read (before.take f.seq) f.text).isNone
  | _ => false

def checked (read : Text → Option Text) (inside : Text → Nat → Bool) (whole : Text → Span → Bool) (l : Ledger) : Bool :=
  l.zipIdx.all fun (e, seq) => entryHolds read inside whole (l.take seq) seq e

/-! ### What the theorems speak about -/

/-- The ledger holds this event, in whatever session. -/
def Records (l : Ledger) (event : Event) : Prop := ∃ session, ⟨session, event⟩ ∈ l

/-- The ledger holds everything a fragment rests on: the bytes of a source, a text that was taken from these very bytes, and the place in that text. -/
def Fragment.recorded (l : Ledger) (id : Text) (f : Fragment) : Prop :=
  Records l (.stored f.snapshot f.source) ∧ Records l (.extracted f.snapshot f.text) ∧ ∃ table, Records l (.segmented f.snapshot f.text table) ∧ (id, f.span) ∈ table

/-- The handle was issued for this, and that is in the history of the session. -/
def Issued (l : Ledger) (viewer handle : Text) (target : Target) : Prop :=
  ∃ n session, l[n]? = some ⟨session, .issued handle target⟩ ∧ Sees (sessions l) viewer ⟨n, session⟩

end Keraia.Claim

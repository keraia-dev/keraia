-- SPDX-License-Identifier: AGPL-3.0-only
import Keraia.Model.Text

/-!
How a verdict about a bibliography entry follows from recorded registry answers: D-ID and D-RETRACT,
`packages/kernel/src/registry/{identity,status}.ts`.

Given, not modelled: how an answer is read from JSON or XML, and how well one record fits the entry
(`compareWork`). What is modelled is everything after that: who has to be asked, what silence means,
and when it may be said that a work does not exist. Flags and suggestions are left out.
-/

namespace Keraia.Registry

inductive Verdict where | pass | fail | inconclusive
deriving DecidableEq

/-- A reason as `CheckReason` spells it. -/
abbrev Reason := Text

/-- A verdict; only a pass comes without a reason. -/
inductive Outcome where
  | pass
  | fail (why : Reason)
  | inconclusive (why : Reason)
deriving DecidableEq

def Outcome.verdict : Outcome → Verdict
  | .pass => .pass | .fail _ => .fail | .inconclusive _ => .inconclusive

/-! ## Records -/

inductive Effect where | retracted | withdrawn | reinstated | concern | correction | none | unknown
deriving DecidableEq

structure Notice where
  effect : Effect
  /-- As the registry writes it; empty if there is no date. -/
  date : Text

/-- `matches`, or the field that keeps a record from being the work of the entry. -/
inductive Fit where | matches | unconfirmed | authors | year | title | other
deriving DecidableEq

/-- What the first version of a preprint says, where the question makes sense. -/
inductive Earlier where
  | notAsked | open | silent (why : Reason)
  /-- Whether the entry fits the title that version had. -/
  | answered (fits : Bool)

/-- One record of one registry, compared with the entry. -/
structure Record where
  /-- Who sent it. -/
  registry : Text
  /-- Its own identifiers. -/
  ids : List Text
  /-- Other forms of the same work, as the registry links them. -/
  forms : List Text := []
  fit : Fit
  samePeople : Bool := false
  /-- Nobody whom the entry names is one of its authors. -/
  otherPeople : Bool := false
  /-- It differs only in the order of the authors. -/
  reordered : Bool := false
  yearFar : Bool := false
  years : List Nat := []
  venues : List Text := []
  /-- Its title is the name of the volume or journal in which the entry places the work. Or the entry is a book, and this is a chapter of it. -/
  isPlace : Bool := false
  /-- Its titles and the names of its authors, for the question whether two records are of one work. -/
  titles : List Text := []
  authors : List Text := []
  preprint : Bool := false
  /-- Its title is similar to that of the entry, and not the same. If something in it says that it may be another work (`Part II`), the fit is `unconfirmed`. -/
  close : Bool := false
  /-- Its title has words in common with the title of the entry. -/
  similar : Bool := false
  earlier : Earlier := .notAsked
  /-- How many fields agree, and which, as a number: of several records the one with the highest describes the entry best. -/
  score : Nat := 0
  /-- Same title and venue, and only the year or only the authors differ: this is the work itself, not one that the registries have in its place. -/
  sameButOne : Bool := false
  /-- Only OpenAlex sends these with an answer to a title, and only D-RETRACT looks at them. -/
  notices : List Notice := []

/-! ## D-ID -/

inductive Lookup where
  | found (r : Record)
  /-- The registry answered, and has no such record. -/
  | absent
  /-- No answer that can be used, for whatever reason. -/
  | silent (why : Reason)
  /-- Not asked yet. -/
  | open

inductive Agency where | open | silent (why : Reason) | missing | crossref | datacite | another

/-- What doi.org says about a DOI that the registry of its agency does not have. When a journal moves to another publisher, its articles get new DOIs, and the
agencies list them under these alone. -/
inductive Successor where
  | open
  /-- There is no other DOI, or doi.org is silent. -/
  | none
  /-- There is one, and this is what `resolve` says about it. -/
  | moved (to : Lookup)

/-- Everything the registries said about one identifier of the entry. -/
structure DoiAnswers where
  id : Text
  arxiv : Bool
  agency : Agency
  crossref : Lookup
  datacite : Lookup
  /-- The record the agency itself hands out. -/
  csl : Lookup
  history : Lookup
  successor : Successor := .none

def firstPresent : List Lookup → Option Lookup
  | [] => none
  | .absent :: r => firstPresent r
  | l :: _ => some l

def noRecord : Reason := t!"no_independent_record"

/-- The record of a DOI from the agency that registered it. Absent only if the agency's directory says so. -/
def resolve (a : DoiAnswers) : Lookup :=
  if a.arxiv then match a.datacite with
    | .absent | .silent _ => a.history
    | l => l
  else match a.agency with
    | .open => .open
    | .missing => .absent
    | .silent why => (firstPresent [a.crossref, a.datacite]).getD (.silent why)
    | .crossref => (firstPresent [a.crossref]).getD unlisted
    | .datacite => (firstPresent [a.datacite]).getD unlisted
    | .another => handedOut
where
  /-- The DOI exists, so a missing record is not a "no". -/
  handedOut : Lookup := match a.csl with
    | .absent => .silent noRecord
    | l => l
  unlisted : Lookup := match a.successor with
    | .open => .open
    | .none => handedOut
    | .moved to => to

/-- An answer to a question about a title. -/
structure Answer where
  silence : Option Reason
  /-- Whether everything the registry found is here. -/
  complete : Bool
  /-- OpenAlex only names the works that it finds, and is asked for the record of each. This is why the first of those that are missing is not at hand. -/
  unread : Option Reason := none
  records : List Record

/-- What one registry said about the title, and about the title with the author, where that is asked. `none`: not asked yet. -/
structure TitleAnswers where
  first : Option Answer
  second : Option Answer
  /-- Whether a list that is cut off may be narrowed by the author. arXiv is not asked for one, and only DBLP finds `O'Neil` however it is spelt. -/
  narrows : Bool
  /-- What it said about each half of the title. All but Crossref want every word of a title, so one slip hides the work. DBLP is asked for a half
  together with the first author, if the entry names one. -/
  halves : List (Option Answer) := []
  /-- When this registry has answered, the best record so far agrees with the entry in every field that both have. -/
  clean : Bool := false

structure Search where
  records : List Record := []
  silence : Option Reason := none
  open_ : Bool := false

def ambiguous : Reason := t!"ambiguous_match"

def fitting (a : Answer) : List Record := a.records.filter (·.fit ≠ .other)
def hits (rs : List Record) : List Record := rs.filter (·.fit = .matches)

/-- A list that is cut off says nothing about what is not on it. -/
def silenceOf (a : Answer) (found : List Record) : Option Reason :=
  match a.silence with
  | some why => some why
  | none => if a.complete || !(hits found).isEmpty then a.unread else some ambiguous

def searchOne (t : TitleAnswers) : Search :=
  match t.first with
  | none => { open_ := true }
  | some a =>
    let found := fitting a
    if (hits found).isEmpty && a.silence.isNone && !a.complete && t.narrows then
      match t.second with
      | none => { records := found, silence := silenceOf a found, open_ := true }
      | some b => let more := found ++ fitting b; { records := more, silence := silenceOf b more }
    else { records := found, silence := silenceOf a found }

/-- What a registry says to a half of the title. -/
def searchHalf : Option Answer → Search
  | none => { open_ := true }
  | some a => { records := fitting a, silence := silenceOf a (fitting a) }

/-- Several questions as one: the first silence counts. -/
def together : List Search → Search
  | [] => {}
  | one :: r =>
    let rest := together r
    { records := one.records ++ rest.records, silence := one.silence.or rest.silence, open_ := one.open_ || rest.open_ }

/-- Where nobody needs the word of a registry, its silence does not matter. -/
def hear (needed : Bool) (s : Search) : Search := if needed then s else { s with silence := none }

def search (ts : List TitleAnswers) : Search := together (ts.map searchOne)

/-- Without words in the title there is nothing to look up. -/
def searchTitle (hasTitle : Bool) (ts : List TitleAnswers) : Search := if hasTitle then search ts else { silence := some t!"no_identifier" }

/-- While a question is open the verdict is provisional, and says so. -/
def pending : Outcome := .inconclusive t!"registry_unavailable"

def reasonOf : Fit → Reason
  | .authors => t!"author_mismatch" | .year => t!"year_mismatch" | _ => t!"title_mismatch"

/-- A registry says that the two are forms of one work. -/
def linked (a b : Record) : Bool := (a.ids ++ a.forms).any (b.ids ++ b.forms).contains
def samePlace (a b : Record) : Bool := a.years.any b.years.contains && a.venues.any b.venues.contains
def Record.sameTitle (a b : Record) : Bool := a.titles.head?.any b.titles.contains
/-- Two records with one title and the same authors, as those of a preprint and of the article that it became. -/
def oneWork (a b : Record) : Bool := a.sameTitle b && !a.authors.isEmpty && a.authors = b.authors
/-- What shows of several records that they are those of one work, if the entry has no title: every one is linked to the first, or has one title with it. -/
def ofOneWork : List Record → Bool
  | [] => true
  | first :: rest => rest.all fun r => linked r first || r.sameTitle first
def Record.hasDoi (r : Record) : Bool := r.ids.any (t!"doi:").isPrefixOf
def Record.onArxiv (r : Record) : Bool := r.ids.any (t!"arxiv:").isPrefixOf

/-- The work of the entry is registered apart from the one under its identifier: `Part I` and `Part II`, or two works with one title. A record
without a DOI cannot say so for a title that is only similar. For a work of other people it can, by the place and the year. Two records of arXiv are always
two works, also if both are preprints. -/
def sibling (found : List Record) (wrong : Record) : Bool :=
  let namesake := wrong.fit = .authors && wrong.otherPeople
  let bothOnArxiv := wrong.onArxiv && found.any (·.onArxiv)
  !found.isEmpty && (namesake || (wrong.fit = .title && (bothOnArxiv || !wrong.preprint))) &&
    found.all fun r => !linked r wrong && (r.hasDoi || (bothOnArxiv && r.onArxiv) || (namesake && !samePlace r wrong))

/-- A record that disagrees may be a later version; then the version the entry means decides. -/
def viaEarlier (r : Record) : Lookup :=
  match r.earlier with
  | .notAsked => .found r
  | .open => .open
  | .silent why => .silent why
  | .answered fits => .found (if fits then { r with fit := .matches } else r)

def Lookup.record? : Lookup → Option Record | .found r => some r | _ => none
def Lookup.silence? : Lookup → Option Reason | .silent why => some why | _ => none
def Lookup.isOpen : Lookup → Bool | .open => true | _ => false
def Lookup.isAbsent : Lookup → Bool | .absent => true | _ => false

/-- DBLP and another registry both have the right people in one order, which is not that of the entry. -/
def orderAgreed (seen : List Record) : Bool :=
  seen.any fun a => a.reordered && a.registry = t!"dblp" && seen.any fun b => b.reordered && b.registry ≠ t!"dblp" && !b.onArxiv && a.authors = b.authors

/-- What a record that differs says about the entry, if nobody has one that fits. Publishers mix up lists of authors, too, and OpenAlex copies them. So if only
the order differs, it takes DBLP and one more registry that has the same order, and not from arXiv: DBLP copies that. -/
def convict (seen : List Record) (wrong : Record) : Outcome := if wrong.reordered && !orderAgreed seen then .inconclusive ambiguous else .fail (reasonOf wrong.fit)

/-- People cite an article under the title that its preprint had. arXiv has that title, and often the DOI of the article. `arxiv` is what it says about the
title of the entry. Without a link nobody can say whether its record is a preprint of this article. -/
def underFirstTitle (arxiv : Search) (article : Record) : Option Outcome :=
  if article.fit ≠ .title then none else
  match arxiv.records.find? fun r => r.fit = .matches || r.fit = .year with
  | some preprint => some (if linked preprint article then .pass else .inconclusive (arxiv.silence.getD ambiguous))
  | none => arxiv.silence.map .inconclusive

/-- A title that is only similar may be that of another paper of these people. So a record that fits has to be linked to this one. If none is, arXiv is asked. -/
def confirmed (named : List Record) (wrong : Record) : Bool := named.any fun r => !wrong.close || linked r wrong
def asksArxiv (named : List Record) (wrong : Record) : Bool := wrong.fit = .title && !sibling named wrong && !confirmed named wrong

/-- What follows from the record of an identifier that does not fit the entry. `found` is what other registries say about the title, `arxiv` what arXiv does,
and `known` are the records of all identifiers. -/
def judge (hasAuthors : Bool) (found arxiv : Search) (known : List Record) (wrong : Record) : Outcome :=
  let named := hits found.records
  if sibling named wrong then .fail t!"identifier_conflict"
  else if wrong.fit ≠ .other then
    if confirmed named wrong then .pass
    else match underFirstTitle arxiv wrong with
      | some first => first
      | none => match found.silence with
        | some why => .inconclusive why
        | none => if !named.isEmpty || wrong.fit = .unconfirmed then .inconclusive ambiguous else convict (known ++ found.records) wrong
  -- The same people in the same year under another title: only a separate record of the claimed title tells the two apart. Not even that does
  -- for a preprint, which may have been renamed for publication.
  else if wrong.samePeople && !wrong.yearFar && hasAuthors && ((wrong.preprint && wrong.similar) || !named.any (!linked · wrong)) then .inconclusive (found.silence.getD ambiguous)
  else .fail t!"identifier_conflict"

/-- Every identifier has to hold: one failure is enough to fail the entry, and one doubt to leave it open. -/
def worst (all : List Outcome) : Outcome := ((all.find? (·.verdict = .fail)).or (all.find? (·.verdict = .inconclusive))).getD .pass

/-- What OpenAlex says when it is asked for the journal in which the entry places the work. -/
inductive Journal where
  | open
  | silent (why : Reason)
  | answered (known : Bool)

/-- An entry of a bibliography with everything the registries said about it. -/
structure Entry where
  /-- Identifiers that the entry states as those of the work. -/
  dois : List DoiAnswers
  /-- For each address of a web page the DOIs that it may contain, the longest first. -/
  links : List (List DoiAnswers) := []
  /-- Identifiers in the middle of a note. They may be those of other works. -/
  mentions : List DoiAnswers := []
  hasTitle : Bool
  hasAuthors : Bool
  /-- Whether the registries together would know such a work if it existed. If not, only a record of the work itself can speak against the entry. -/
  indexed : Bool
  /-- DBLP has all papers that appeared in this place. Then nobody needs the word of OpenAlex. -/
  inDblp : Bool
  /-- These three are asked about every title. Were it a list that may be empty, "nobody knows it" could be said without asking anybody. -/
  dblp : TitleAnswers
  openalex : TitleAnswers
  crossref : TitleAnswers
  /-- arXiv is asked with the others if the entry is a preprint that is there. For any other entry it is asked only for the first title of an article. -/
  arxiv : TitleAnswers
  isPreprint : Bool := false
  /-- `none` if the entry names no journal. -/
  journal : Option Journal := none

/-- Everybody who is asked about a title, and whether "nobody knows it" takes an answer of theirs. Crossref takes many seconds, so it comes last. -/
def Entry.asked (e : Entry) : List (Bool × TitleAnswers) := (true, e.dblp) :: (!e.inDblp, e.openalex) :: ((if e.isPreprint then [(!e.inDblp, e.arxiv)] else []) ++ [(true, e.crossref)])

/-- Who is asked about the title because something is wrong with an identifier. -/
def Entry.witnesses (e : Entry) : List TitleAnswers := [e.dblp, e.openalex, e.crossref]
def Entry.titles (e : Entry) : Search := searchTitle e.hasTitle e.witnesses
def Entry.firstTitle (e : Entry) : Search := searchTitle e.hasTitle [e.arxiv]

/-! ### By the title -/

/-- The first of the records with the highest score. -/
def best (rs : List Record) : Option Record :=
  rs.foldl (init := none) fun found r => match found with | some b => if b.score < r.score then some r else some b | none => some r

/-- Whether the registries have the journal at all. It does not matter if DBLP has all papers that appeared there, nor for arXiv, which is asked itself. -/
def Entry.doubt (e : Entry) : Option Journal := if e.inDblp || e.isPreprint then none else e.journal

/-- Of the records that nearly fit, the one that describes the entry best. -/
def Search.nearest (s : Search) : Option Record := best (s.records.filter fun r => r.fit = .year ∨ r.fit = .title ∨ r.fit = .authors)

/-- What follows if nobody has a record that fits. Nothing is held against an entry while somebody is silent, while one of the records may be the work, or if
the registries miss most works of this kind, or the whole journal. -/
def withoutHit (e : Entry) (s : Search) : Outcome :=
  let nearest := s.nearest
  let unconfirmed := s.records.any (·.fit = .unconfirmed)
  let verdict := match nearest with | some r => convict s.records r | none => .fail t!"not_found"
  let unlessSilent (o : Outcome) : Outcome := match s.silence with | some why => .inconclusive why | none => o
  let unknown := .inconclusive (if nearest.isSome || unconfirmed then ambiguous else noRecord)
  if nearest.any (·.sameButOne) then unlessSilent verdict
  else if !e.indexed then unknown
  else unlessSilent (if unconfirmed then .inconclusive ambiguous else
    match e.doubt with
    | none | some (.answered true) => verdict
    | some (.answered false) => unknown
    | some (.silent why) => .inconclusive why
    | some .open => pending)

/-- The first record that nearly fits and is one of arXiv. The title of a preprint or the list of its authors may have been changed since the entry was written. -/
def Search.preprint (s : Search) : Option Record :=
  s.records.find? fun r => (r.fit = .year || r.fit = .title || r.fit = .authors) && r.onArxiv

/-- The record that nearly fits may be that of an article that the entry cites under its first title. -/
def byFirstTitle (e : Entry) (s : Search) : Outcome :=
  match s.nearest with
  | some r => if r.fit = .title && e.firstTitle.open_ then pending else (underFirstTitle e.firstTitle r).getD (withoutHit e s)
  | none => withoutHit e s

/-- If nobody has a record that fits, the first version of a preprint may. -/
def byFirstVersion (e : Entry) (s : Search) : Outcome :=
  match s.preprint.map Record.earlier with
  | some .open => pending
  | some (.silent why) => .inconclusive why
  | some (.answered true) => .pass
  | _ => byFirstTitle e s

/-- Only OpenAlex has this record. It may be that of a copy in a repository, which does not tell of a retraction. -/
def Record.isCopy (r : Record) : Bool := r.ids.head?.any (t!"openalex:").isPrefixOf

/-- What follows from records that fit. If the best one is a copy, somebody who is silent may know the article, and that it was retracted. -/
def accept (s : Search) : Outcome :=
  match s.silence with
  | some why => if (best (hits s.records)).any (·.isCopy) then .inconclusive why else .pass
  | none => .pass

/-- `s` is everything that was said so far, and `enough` whether a record that fits ends the search here. -/
def step (s : Search) (enough : Bool) (next : Outcome) : Outcome := if s.open_ then pending else if enough && !(hits s.records).isEmpty then accept s else next

/-- The registries are asked one after another, until there is a record without any doubt. After the last one every record that fits is enough. -/
def inTurn (next : Search → Outcome) (s : Search) : List (Bool × TitleAnswers) → Outcome
  | [] => next s
  | (needed, t) :: r =>
    let s := together [s, hear needed (searchOne t)]
    step s (r.isEmpty || (t.clean && (best (hits s.records)).any (!·.isCopy))) (inTurn next s r)

/-- As long as nobody has anything like the title, everybody is asked for each half of it. -/
def withHalves (s : Search) : List (Bool × TitleAnswers) → Search
  | [] => s
  | (needed, t) :: r => if s.records.isEmpty && !s.open_ then withHalves (together [s, hear needed (together (t.halves.map searchHalf))]) r else s

def identifyByTitle (e : Entry) : Outcome :=
  if e.hasTitle then inTurn (fun s => let all := withHalves s e.asked; step all true (byFirstVersion e all)) {} e.asked else .inconclusive t!"no_identifier"

/-! ### By identifiers -/

def Agency.isMissing : Agency → Bool | .missing => true | _ => false
def Agency.isOpen : Agency → Bool | .open => true | _ => false

/-- Publishers append to the DOI in an address, and only the directory of agencies knows which part is the DOI: the first one that it does not deny. -/
def inAddress (readings : List DoiAnswers) : Option DoiAnswers := readings.find? (!·.agency.isMissing)

def Entry.stated (e : Entry) : List DoiAnswers := e.dois ++ e.links.filterMap inAddress

/-- The identifiers that have to belong to the work. One that a note only mentions counts if there is no other one and it fits. -/
def Entry.identifiers (e : Entry) : List DoiAnswers :=
  if e.stated.isEmpty then e.mentions.filter fun d => (resolve d).record?.any (·.fit = .matches) else e.stated

/-- Which ones these are, is not known yet. -/
def Entry.unread (e : Entry) : Bool := e.links.flatten.any (·.agency.isOpen) || (e.stated.isEmpty && e.mentions.any fun d => (resolve d).isOpen)

/-- The DOI of a volume says nothing about a paper in it. -/
def Record.isVolume (r : Record) : Bool := r.fit = .other && r.isPlace

def identifyById (e : Entry) : Outcome :=
  let lookups := e.identifiers.map resolve
  let records := (lookups.filterMap (·.record?)).filter (!·.isVolume)
  if lookups.any (·.isOpen) then pending
  else if lookups.all (·.record?.any (·.isVolume)) then identifyByTitle e else
  let matched := hits records
  let others := (records.filter fun r => r.fit ≠ .matches && !matched.any (linked · r)).map viaEarlier
  let known := matched ++ others.filterMap (·.record?)
  let wrong := known.filter fun r => r.fit ≠ .matches && !(hits known).any (oneWork · r)
  let absent := lookups.any (·.isAbsent)
  let doubts := (lookups ++ others).filterMap (·.silence?) ++ if e.hasTitle || ofOneWork matched then [] else [ambiguous]
  if others.any (·.isOpen) || ((absent || !wrong.isEmpty) && e.titles.open_) || (!absent && wrong.any (asksArxiv (hits e.titles.records)) && e.firstTitle.open_) then pending
  else if absent then
    -- the directory denies the identifier, and a registry has a record under it
    if (known ++ e.titles.records).any fun r => e.identifiers.any fun d => (resolve d).isAbsent && r.ids.contains d.id then .inconclusive t!"registries_disagree"
    else .fail t!"identifier_not_found"
  else worst (wrong.map (judge e.hasAuthors e.titles e.firstTitle known) ++ doubts.map .inconclusive)

def identify (e : Entry) : Outcome := if e.unread then pending else if e.identifiers.isEmpty then identifyByTitle e else identifyById e

/-! ### What the theorems speak about -/

/-- What a rule can see of two records that are those of one work. -/
def Record.tied (a b : Record) : Prop := a = b ∨ linked a b = true ∨ a.sameTitle b = true

/-- The registries gave this record for this identifier. -/
def DoiAnswers.has (d : DoiAnswers) (r : Record) : Prop := d.crossref = .found r ∨ d.datacite = .found r ∨ d.csl = .found r ∨ d.history = .found r ∨ d.successor = .moved (.found r)

def TitleAnswers.has (t : TitleAnswers) (r : Record) : Prop := ∃ a, (t.first = some a ∨ t.second = some a ∨ some a ∈ t.halves) ∧ r ∈ a.records

/-- Every identifier that the entry holds, whether it counts or not. -/
def Entry.all (e : Entry) : List DoiAnswers := e.dois ++ e.links.flatten ++ e.mentions

/-- Every registry that is asked about the title. -/
def Entry.everybody (e : Entry) : List TitleAnswers := e.arxiv :: e.asked.map (·.2)

/-- Every registry that would know the work of the entry. -/
def Entry.judges (e : Entry) : List TitleAnswers := (e.asked.filter (·.1)).map (·.2)

/-- Some registry returned this record. -/
def Entry.has (e : Entry) (r : Record) : Prop := (∃ d ∈ e.all, d.has r) ∨ ∃ t ∈ e.everybody, t.has r

/-- The record is the work of the entry, as it is or as its first version was. -/
def Record.agrees (r : Record) : Prop := r.fit = .matches ∨ r.earlier = .answered true

/-- The record is that of an article that the entry cites under its first title: a preprint on arXiv has the title and the people of the entry, and a registry
links the two. Only the year of the preprint may be another one. -/
def Entry.renamed (e : Entry) (article : Record) : Prop :=
  article.fit = .title ∧ ∃ preprint, e.arxiv.has preprint ∧ (preprint.fit = .matches ∨ preprint.fit = .year) ∧ linked preprint article = true

/-- The record is another work, and not the same one under a new title: other people, another year, or the claimed title has a record of its own. -/
def Entry.another (e : Entry) (r : Record) : Prop :=
  (r.fit = .other ∧ (r.samePeople = false ∨ r.yearFar = true ∨ e.hasAuthors = false)) ∨ ∃ t ∈ e.everybody, ∃ r', t.has r' ∧ r'.fit = .matches ∧ linked r' r = false

/-- DBLP and another registry both sent the right people in one order, which is not that of the entry, and the other one did not have it from arXiv. -/
def Entry.orderAgreed (e : Entry) : Prop :=
  ∃ a, e.has a ∧ a.reordered = true ∧ a.registry = t!"dblp" ∧ ∃ b, e.has b ∧ b.reordered = true ∧ b.registry ≠ t!"dblp" ∧ b.onArxiv = false ∧ a.authors = b.authors

def Lookup.quiet : Lookup → Prop | .silent _ | .open => True | _ => False
def Agency.quiet : Agency → Prop | .silent _ | .open => True | _ => False
def Successor.quiet : Successor → Prop | .moved to => to.quiet | _ => True
def quietAnswer : Option Answer → Prop | none => True | some a => a.silence.isSome ∧ a.records = []
def TitleAnswers.quiet (t : TitleAnswers) : Prop := quietAnswer t.first ∧ quietAnswer t.second ∧ ∀ a ∈ t.halves, quietAnswer a

/-- Nobody answered: no network, every registry down, or not asked at all. -/
def Entry.outage (e : Entry) : Prop :=
  (∀ d ∈ e.all, d.agency.quiet ∧ d.crossref.quiet ∧ d.datacite.quiet ∧ d.csl.quiet ∧ d.history.quiet ∧ d.successor.quiet) ∧
  ∀ t ∈ e.everybody, t.quiet

/-- The registry answered, and everything that it found is there. -/
def Answer.full (a : Answer) : Prop := a.silence = none ∧ a.complete = true ∧ a.unread = none

/-- The registry answered, and nothing is missing that could matter: its list is not cut off, or the work is on it, and every record that it named is at hand. -/
def TitleAnswers.answered (t : TitleAnswers) : Prop :=
  ∃ a, (t.first = some a ∨ t.second = some a) ∧ a.silence = none ∧ a.unread = none ∧ (a.complete = true ∨ ∃ r ∈ a.records, r.fit = .matches)

/-- The registry answered in full and has nothing that fits. -/
def TitleAnswers.saysNo (t : TitleAnswers) : Prop := ∃ a, (t.first = some a ∨ t.second = some a) ∧ a.full ∧ ∀ r ∈ a.records, r.fit ≠ .matches

/-- The registry answered in full, and everything that it found is clearly another work. -/
def Answer.nothingLike (a : Answer) : Prop := a.full ∧ ∀ r ∈ a.records, r.fit = .other

/-- An authority says that the identifier does not exist: the directory of DOI agencies, or arXiv about its own. Or it says so of the DOI that has taken its place. -/
def DoiAnswers.missing (d : DoiAnswers) : Prop :=
  (d.arxiv = false ∧ (d.agency matches .missing ∨ d.successor matches .moved .absent)) ∨ (d.arxiv = true ∧ d.history matches .absent)

/-- The registries together would know the work of the entry: it is of a kind that they index, and they have the journal. -/
def Entry.covered (e : Entry) : Prop := e.indexed = true ∧ (e.doubt = none ∨ e.doubt = some (.answered true))

/-! ## D-RETRACT -/

inductive Notices where
  | found (all : List Notice)
  | absent
  | silent (why : Reason)
  | open

def ends (n : Notice) : Bool := n.effect = .retracted || n.effect = .withdrawn

/-- The date of the last reinstatement. -/
def reinstated (all : List Notice) : Option Text :=
  (all.filter (·.effect = .reinstated)).foldl (fun last n => some (match last with | some d => if d < n.date then n.date else d | none => n.date)) none

/-- Notices in force: a reinstatement ends the retractions up to its date. -/
def standing (all : List Notice) : List Notice :=
  match reinstated all with
  | none => all
  | some date => all.filter fun n => !ends n || date < n.date

def Notices.isOpen : Notices → Bool | .open => true | _ => false
def Notices.silence? : Notices → Option Reason | .silent why => some why | _ => Option.none
def Notices.found? : Notices → Option (List Notice) | .found all => some all | _ => Option.none
def Notices.list (n : Notices) : List Notice := n.found?.getD []

/-- One form of a work, by its identifier. -/
structure Form where
  /-- Its own agency, which holds the notices of the publisher. -/
  own : Notices
  openalex : Notices
  /-- OpenAlex keeps one record for a preprint and its article. This is the case if the record it sent is that of another form. -/
  merged : Bool
  /-- By the record of its agency it appeared where the entry places the work. -/
  inPlace : Bool
  /-- By the title or the people of that record it is a form of the named one, and not another work that a record leads to. -/
  sameWork : Bool := true

structure RetractionAnswers where
  /-- The form whose identifier the entry has; `none` if that identifier has no notices, as one of DBLP. -/
  named : Option Form
  /-- The entry places the work in a journal, and does not say that it is a preprint. -/
  inJournal : Bool
  others : List Form
  /-- Further forms to which the records of the named one lead, that of its agency and that of OpenAlex. -/
  further : List Form
  /-- The record of OpenAlex under an ID of its own, if the work has one. -/
  byKey : Option Notices := none
  /-- What OpenAlex says to the title, where that is the only way. -/
  title : Option TitleAnswers

/-- The record of the identifier does not name the journal that the entry names. So it is that of a preprint. -/
def RetractionAnswers.elsewhere (a : RetractionAnswers) : Bool := a.inJournal && a.named.any fun f => f.own.found?.isSome && !f.inPlace

def Form.isArticle (f : Form) : Bool := f.inPlace && f.sameWork

/-- Who names a journal cites the article there, also if the only identifier is that of a preprint. -/
def RetractionAnswers.article (a : RetractionAnswers) : Option Form := if a.elsewhere then (a.others ++ a.further).find? (·.isArticle) else Option.none

def RetractionAnswers.cited (a : RetractionAnswers) : Option Form := a.article.or a.named

/-- Whoever is asked to find the article. -/
def RetractionAnswers.search (a : RetractionAnswers) : List Notices :=
  if a.elsewhere then a.named.toList.map (·.openalex) ++ ((a.others ++ a.further).takeWhile (!·.isArticle)).map (·.own) else []

/-- Every form is asked for its own notices, also one that is not cited: a notice there is a flag. OpenAlex has to answer for the cited form, or for the
others if that one has no identifier. -/
def RetractionAnswers.asked (a : RetractionAnswers) : List Notices :=
  match a.cited with
  | some c => c.own :: c.openalex :: (a.named.toList ++ a.others).map (·.own)
  | Option.none => a.others.flatMap fun o => [o.own, o.openalex]

/-- Whoever is silent here leaves the result open. If no article was found, one of those who were asked for it may hold its retraction. -/
def RetractionAnswers.needed (a : RetractionAnswers) : List Notices := a.asked ++ if a.article.isNone then a.search else []

/-- A record of the work, found by its title: it fits, or some of the authors differ. OpenAlex mixes people up and changes their order. -/
def Record.isWork (r : Record) : Bool := r.fit = .matches || (r.fit = .authors && !r.otherPeople)

/-- What OpenAlex says of a work without an identifier: by its other forms, by the key of its own record, or else by its title. `none` if it has no record of it. -/
def RetractionAnswers.records (a : RetractionAnswers) : Search × Option (List Notice) :=
  match a.others.filterMap (·.openalex.found?) with
  | ns :: more => ({}, some (ns ++ more.flatten))
  | [] => match a.byKey, a.title with
    | some n, _ => ({ silence := n.silence?, open_ := n.isOpen }, n.found?)
    | Option.none, Option.none => ({}, Option.none)
    | Option.none, some t =>
      let found := Registry.search [t]
      let works := found.records.filter (·.isWork)
      let notices := works.flatMap (·.notices)
      if works.isEmpty then ({ found with silence := if found.silence = some ambiguous then Option.none else found.silence }, Option.none)
      -- One record that was retracted is enough for a doubt. "None was" takes all of them.
      else ({ found with silence := if notices.any ends then Option.none else found.silence }, some notices)

/-- Something that has to be known has not been asked yet. -/
def RetractionAnswers.unfinished (a : RetractionAnswers) : Bool := (a.asked ++ a.search).any (·.isOpen) || (a.cited.isNone && a.records.1.open_)

/-- Only the agency of the cited form can fail it. OpenAlex knows retractions that never got a notice, but also keeps
ones that were reversed: its lone word is a doubt, not a verdict. A notice on another form is a flag, which is not modelled. -/
def deriveRetraction (a : RetractionAnswers) : Outcome :=
  if a.unfinished then pending else
  let silence := a.needed.findSome? (·.silence?)
  match a.cited with
  | some c =>
    match (standing c.own.list).find? ends with
    | some n => .fail (if n.effect = .retracted then t!"retracted" else t!"withdrawn")
    | none => match silence with
      | some why => .inconclusive why
      | none =>
        if !c.merged && c.openalex.list.any ends then .inconclusive t!"registries_disagree"
        else if (standing c.own.list).any (·.effect = .unknown) then .inconclusive t!"unrecognized_notice"
        else .pass
  | none =>
    match silence.or a.records.1.silence with
    | some why => .inconclusive why
    | none => match a.records.2 with
      | none => .inconclusive t!"no_identifier"
      | some notices => if notices.any ends then .inconclusive t!"registries_disagree" else .pass

/-- A pass says that a retraction was reversed. Only such a pass ends a retraction that was recorded before (`Label.next`). -/
def reversal (a : RetractionAnswers) : Bool := deriveRetraction a = .pass && a.cited.any (·.own.list.any (·.effect = .reinstated))

/-! ### What the theorems speak about -/

/-- The registry gave an answer, even if only that it has no such record. -/
def Notices.answered (n : Notices) : Prop := n.isOpen = false ∧ n.silence? = Option.none

/-- OpenAlex has a record of the work, by another form, its own key or the title, and these are all its notices. -/
def RetractionAnswers.known (a : RetractionAnswers) (notices : List Notice) : Prop := a.records.2 = some notices

def Notices.quiet : Notices → Prop | .silent _ | .open => True | _ => False

/-- Nobody said anything about the work, or nobody was asked. -/
def RetractionAnswers.outage (a : RetractionAnswers) : Prop :=
  match a.cited with
  | some c => c.own.quiet ∧ c.openalex.quiet
  | none => (∀ o ∈ a.others, o.openalex.quiet) ∧ (∀ n, a.byKey = some n → n.quiet) ∧ ∀ t, a.title = some t → t.quiet

end Keraia.Registry

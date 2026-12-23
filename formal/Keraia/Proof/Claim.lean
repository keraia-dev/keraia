-- SPDX-License-Identifier: AGPL-3.0-only
import Keraia.Model.Claim
import Keraia.Proof.Anchor
import Keraia.Proof.History

namespace Keraia.Claim
open Anchor (Span slice agrees)
open History (Sees sees_iff)

/-! ## What stands in the ledger -/

theorem mem_issues {l : Ledger} {h : Text} {i : Issue} (m : i ∈ issues l h) : l[i.place.seq]? = some ⟨i.place.session, .issued h i.target⟩ := by
  obtain ⟨⟨e, seq⟩, mem, eq⟩ := List.mem_filterMap.mp m
  have at_ := List.mem_zipIdx_iff_getElem?.mp mem
  simp only at at_ eq
  split at eq
  · rename_i h' target ev
    split at eq
    · rename_i same; subst same; cases eq
      obtain ⟨s, event⟩ := e
      simp only at ev; subst ev
      exact at_
    · cases eq
  · cases eq

theorem same_target {l : Ledger} (ok : consistent l = true) {h : Text} {i j : Issue} (hi : i ∈ issues l h) (hj : j ∈ issues l h) : i.target = j.target := by
  have at_ := List.mem_of_getElem? (mem_issues hj)
  have := List.all_eq_true.mp ok _ at_
  simp only [List.all_eq_true, decide_eq_true_eq] at this
  exact this i hi

/-- A handle that was read was issued, for the same thing, in this history. -/
theorem resolve_read {l : Ledger} (ok : consistent l = true) {viewer h : Text} {seq : Nat} {t : Target} (r : resolve l viewer h seq = some (t, true)) : Issued l viewer h t := by
  simp only [resolve] at r
  split at r; · cases r
  rename_i first rest e
  simp only [Option.some.injEq, Prod.mk.injEq, List.any_eq_true, Bool.and_eq_true] at r
  obtain ⟨rfl, i, mem, _, visible⟩ := r
  rw [← e] at mem
  have same : i.target = first.target := same_target ok mem (by rw [e]; simp)
  exact ⟨i.place.seq, i.place.session, same ▸ mem_issues mem, sees_iff.mp visible⟩

theorem extracted_records {l : Ledger} {snapshot text : Text} (h : isExtracted l snapshot text = true) : Records l (.extracted snapshot text) := by
  obtain ⟨⟨s, ev⟩, mem, eq⟩ := List.any_eq_true.mp h
  simp only at eq
  split at eq
  · obtain ⟨rfl, rfl⟩ := of_decide_eq_true eq; exact ⟨s, mem⟩
  · cases eq

theorem textOf_recorded {read : Text → Option Text} {l : Ledger} {snapshot digest : Text} (h : Records l (.extracted snapshot digest)) : textOf read l digest = read digest := by
  have ⟨_, mem⟩ := h
  exact ite_eq_left (List.any_eq_true.mpr ⟨_, mem, by simp⟩)

theorem textOf_fewer {read read' : Text → Option Text} (fewer : ∀ digest text, read' digest = some text → read digest = some text) {l : Ledger} {digest text : Text}
    (h : textOf read' l digest = some text) : textOf read l digest = some text := by
  simp only [textOf] at h ⊢
  split at h
  · rename_i known; rw [ite_eq_left known]; exact fewer _ _ h
  · cases h

theorem last_records {α : Type} {l : Ledger} {tells : Event → Option α} {n : Nat} {x : α} (h : last? l tells = some (n, x)) : ∃ session event, l[n]? = some ⟨session, event⟩ ∧ tells event = some x := by
  obtain ⟨⟨⟨s, event⟩, m⟩, mem, eq⟩ := List.exists_of_findSome?_eq_some h
  obtain ⟨x, told, same⟩ := Option.map_eq_some_iff.mp eq
  cases same
  exact ⟨s, event, List.mem_zipIdx_iff_getElem?.mp (List.mem_reverse.mp mem), told⟩

theorem first_records {α : Type} {l : Ledger} {tells : Event → Option α} {n : Nat} {x : α} (h : first? l tells = some (n, x)) : ∃ session event, l[n]? = some ⟨session, event⟩ ∧ tells event = some x := by
  obtain ⟨⟨⟨s, event⟩, m⟩, mem, eq⟩ := List.exists_of_findSome?_eq_some h
  obtain ⟨x, told, same⟩ := Option.map_eq_some_iff.mp eq
  cases same
  exact ⟨s, event, List.mem_zipIdx_iff_getElem?.mp mem, told⟩

theorem source_records {l : Ledger} {snapshot source : Text} (h : source? l snapshot = some source) : Records l (.stored snapshot source) := by
  obtain ⟨⟨_, _⟩, found, rfl⟩ := Option.map_eq_some_iff.mp h
  obtain ⟨s, event, at_, eq⟩ := last_records found
  split at eq
  · split at eq
    · rename_i same; subst same; cases eq; exact ⟨s, List.mem_of_getElem? at_⟩
    · cases eq
  · cases eq

theorem fragment_records {l : Ledger} {id : Text} {f : Fragment} (h : fragment? l id = some f) :
    ∃ session table, l[f.seq]? = some ⟨session, .segmented f.snapshot f.text table⟩ ∧ (id, f.span) ∈ table ∧ Records (l.take f.seq) (.stored f.snapshot f.source) := by
  obtain ⟨⟨⟨s, event⟩, n⟩, mem, eq⟩ := List.exists_of_findSome?_eq_some h
  simp only at eq
  split at eq
  · obtain ⟨span, row, eq⟩ := Option.bind_eq_some_iff.mp eq
    obtain ⟨source, stored, rfl⟩ := Option.map_eq_some_iff.mp eq
    exact ⟨s, _, List.mem_zipIdx_iff_getElem?.mp (List.mem_reverse.mp mem), List.mem_reverse.mp (mem_of_lookup row), source_records stored⟩
  · cases eq

theorem search_records {l : Ledger} {id : Text} {n : Nat} {f : Search} (h : search? l id = some (n, f)) : Records l (.search id f) := by
  obtain ⟨s, event, at_, eq⟩ := first_records h
  split at eq
  · split at eq
    · rename_i same; subst same; cases eq; exact ⟨s, List.mem_of_getElem? at_⟩
    · cases eq
  · cases eq

theorem records_take {l : Ledger} {n m : Nat} (le : n ≤ m) {e : Event} (h : Records (l.take n) e) : Records (l.take m) e :=
  have ⟨s, mem⟩ := h
  ⟨s, (List.take_prefix_take_left le).subset mem⟩

/-! ## Lists -/

theorem mapM_some {α β : Type} {f : α → Option β} : ∀ {xs : List α} {ys : List β}, xs.mapM f = some ys → ys.length = xs.length ∧ ∀ (i : Nat) x y, xs[i]? = some x → ys[i]? = some y → f x = some y := by
  intro xs
  induction xs with
  | nil => intro ys h; simp at h; subst h; simp
  | cons x xs ih =>
    intro ys h
    simp only [List.mapM_cons, Option.pure_def, Option.bind_eq_bind, Option.bind_eq_some_iff, Option.some.injEq] at h
    obtain ⟨y, hy, rest, hr, rfl⟩ := h
    have ⟨a, b⟩ := ih hr
    refine ⟨by simp [a], fun i x' y' hx hy' => ?_⟩
    cases i with
    | zero => simp at hx hy'; subst hx hy'; exact hy
    | succ i => simp at hx hy'; exact b i x' y' hx hy'

/-- If every result of `f` can be replaced by one of `g` without breaking `p`, so can the list of them. -/
theorem mapM_replace {α β γ : Type} {f g : α → Option β} {p : γ → β → Bool} : ∀ {as : List α} {bs : List β} {cs : List γ},
    (∀ a ∈ as, ∀ b c, f a = some b → p c b = true → ∃ b', g a = some b' ∧ p c b' = true) → as.mapM f = some bs → bs.length = cs.length → ((cs.zip bs).all fun (c, b) => p c b) = true →
    ∃ bs', as.mapM g = some bs' ∧ bs'.length = cs.length ∧ ((cs.zip bs').all fun (c, b) => p c b) = true := by
  intro as
  induction as with
  | nil => intro bs cs _ h len _; simp at h; subst h; exact ⟨[], rfl, len, by simp⟩
  | cons a as ih =>
    intro bs cs step h len all
    simp only [List.mapM_cons, Option.pure_def, Option.bind_eq_bind, Option.bind_eq_some_iff, Option.some.injEq] at h
    obtain ⟨b, hb, rest, hr, rfl⟩ := h
    cases cs with
    | nil => simp at len
    | cons c cs =>
      simp only [List.zip_cons_cons, List.all_cons, Bool.and_eq_true] at all
      have ⟨b', hb', pb⟩ := step a (by simp) b c hb all.1
      have ⟨rest', hr', len', all'⟩ := ih (fun a m => step a (by simp [m])) hr (by simpa using len) all.2
      exact ⟨b' :: rest', by simp [hb', hr'], by simp [len'], by simp only [List.zip_cons_cons, List.all_cons, pb, Bool.true_and]; exact all'⟩

theorem slice_slice (t : Text) (outer s : Span) (inside : s.stop ≤ (slice t outer).length) : slice (slice t outer) s = slice t ⟨outer.start + s.start, outer.start + s.stop⟩ := by
  simp only [slice, List.length_take, List.length_drop] at *
  rw [List.drop_take, List.take_take, List.drop_drop]
  congr 1
  omega

/-! ## The derivation -/

section
variable {read : Text → Option Text} {inside : Text → Nat → Bool} {whole : Text → Span → Bool} {l : Ledger} {seq : Nat} {viewer : Text}

theorem derive_ok {line : Line} {d : Derived} (h : derive read inside whole l seq viewer line = .ok d) :
    consistent l = true ∧ (∀ p ∈ line.handles, handleProblem l viewer seq p = none) ∧ traceProblems l viewer seq line.traces = [] ∧
    line.markers.mapM (bind read inside whole l viewer seq) = some d.evidence ∧ ∃ found, line.traces.mapM (searchOf l viewer seq) = some found ∧ d.traces = found.map Prod.fst := by
  simp only [derive] at h
  split at h; · cases h
  rename_i ok
  split at h
  · rename_i none_
    have ⟨handles, traces⟩ := List.append_eq_nil_iff.mp none_
    split at h
    · rename_i evidence found bound looked
      cases h
      exact ⟨by simpa using ok, List.filterMap_eq_nil_iff.mp handles, traces, bound, found, looked, rfl⟩
    · cases h
  · cases h

theorem marker_handle {line : Line} {m : Marker} (h : m ∈ line.markers) : (m.handle, true) ∈ line.handles := by
  simp only [Line.handles, List.mem_eraseDups, List.mem_append, List.mem_map]; exact .inl ⟨m, h, rfl⟩

theorem trace_handle {line : Line} {t : Text} (h : t ∈ line.traces) : (t, false) ∈ line.handles := by
  simp only [Line.handles, List.mem_eraseDups, List.mem_append, List.mem_map]; exact .inr ⟨t, h, rfl⟩

/-- What the evidence of a marker is, in the order of the cases in `bind`. -/
theorem bind_some {m : Marker} {x : Evidence × Option Unplaced} (ok : consistent l = true) (clean : handleProblem l viewer seq (m.handle, true) = none)
    (b : bind read inside whole l viewer seq m = some x) :
    ∃ f, Issued l viewer m.handle (.fragment x.1.fragment) ∧ fragment? l x.1.fragment = some f ∧ x.1.anchor = m.anchor ∧ x.1.quotes = m.quotes ∧
      ((m.anchor = none ∧ x.1.span = none ∧ x.1.quote = none ∧ x.2 = none) ∨
       (∃ a, m.anchor = some a ∧ textOf read (l.take f.seq) f.text = none ∧ x.1.span = none ∧ x.1.quote = none ∧ x.2 = some .noText) ∨
       (∃ why, x.2 = some why ∧ why ≠ .noText) ∨
       ∃ a text s, m.anchor = some a ∧ textOf read (l.take f.seq) f.text = some text ∧ Anchor.locate (inside x.1.fragment) (slice text f.span) a = .ok s ∧ x.2 = none ∧
         x.1.span = some ⟨f.span.start + s.start, f.span.start + s.stop⟩ ∧ x.1.quote = some (slice (slice text f.span) s) ∧ (m.quotes = true → whole x.1.fragment s = true)) := by
  simp only [bind] at b
  split at b
  · rename_i id seen r
    obtain ⟨f, hf, eq⟩ := Option.map_eq_some_iff.mp b
    have yes : seen = true := by
      simp only [handleProblem, r] at clean
      cases seen <;> simp at clean ⊢
    subst yes
    have issued := resolve_read ok r
    split at eq
    · subst eq; exact ⟨f, issued, hf, rfl, rfl, .inl ⟨by assumption, rfl, rfl, rfl⟩⟩
    · subst eq; exact ⟨f, issued, hf, rfl, rfl, .inr (.inl ⟨_, by assumption, by assumption, rfl, rfl, rfl⟩)⟩
    · split at eq
      · subst eq; exact ⟨f, issued, hf, rfl, rfl, .inr (.inr (.inl ⟨_, rfl, by simp⟩))⟩
      · split at eq
        · subst eq; exact ⟨f, issued, hf, rfl, rfl, .inr (.inr (.inl ⟨_, rfl, by simp⟩))⟩
        · rename_i sentences
          subst eq; exact ⟨f, issued, hf, rfl, rfl, .inr (.inr (.inr ⟨_, _, _, by assumption, by assumption, by assumption, rfl, rfl, rfl, fun q => by simpa [q] using sentences⟩))⟩
  · cases b

theorem searchOf_some {t id : Text} {s : Search} (ok : consistent l = true) (clean : handleProblem l viewer seq (t, false) = none) (h : searchOf l viewer seq t = some (id, s)) :
    Issued l viewer t (.search id) ∧ Records l (.search id s) := by
  simp only [searchOf] at h
  split at h
  · rename_i id' seen r
    obtain ⟨s', hs, eq⟩ := Option.map_eq_some_iff.mp h
    cases eq
    have yes : seen = true := by
      simp only [handleProblem, r] at clean
      cases seen <;> simp at clean ⊢
    exact ⟨resolve_read ok (yes ▸ r), search_records hs⟩
  · cases h

/-- What the text at hand gives, the comparison without the text accepts. -/
theorem located_fits {f : Fragment} {e : Evidence} {text : Text} {a : Anchor.Anchor} {s : Span} (known : fragment? l e.fragment = some f) (anchor : e.anchor = some a)
    (found : Anchor.locate (inside e.fragment) (slice text f.span) a = .ok s) (span : e.span = some ⟨f.span.start + s.start, f.span.start + s.stop⟩)
    (quote : e.quote = some (slice (slice text f.span) s)) : fits l e = true := by
  have ⟨some_, within⟩ : s.start < s.stop ∧ s.stop ≤ (slice text f.span).length := by
    cases a with
    | exact p => exact ⟨(Anchor.locate_exact found).1, (Anchor.locate_exact found).2.1⟩
    | range a b => have ⟨_, _, _, _, _, _, _⟩ := Anchor.locate_range found; omega
  have size : (slice text f.span).length ≤ f.span.stop - f.span.start := by simp only [slice, List.length_take]; omega
  simp only [fits, anchor, span, known, quote]
  simp [Anchor.located_agrees found, Anchor.slice_length within]; omega
end

/-! ## What was recorded -/

theorem checked_entry {read : Text → Option Text} {inside : Text → Nat → Bool} {whole : Text → Span → Bool} {l : Ledger} (c : checked read inside whole l = true) {seq : Nat} {e : Entry} (h : l[seq]? = some e) :
    entryHolds read inside whole (l.take seq) seq e = true :=
  List.all_eq_true.mp c (e, seq) (List.mem_zipIdx_iff_getElem?.mpr h)

section
variable {read : Text → Option Text} {inside : Text → Nat → Bool} {whole : Text → Span → Bool} {l : Ledger} {seq : Nat} {session : Option Text} {line : Line} {evidence : List Evidence} {traces : List Text}

theorem claim_holds (c : checked read inside whole l = true) (h : l[seq]? = some ⟨session, .claim line evidence traces⟩) :
    ∃ viewer d, session = some viewer ∧ derive read inside whole (l.take seq) seq viewer line = .ok d ∧ d.traces = traces ∧ d.evidence.length = evidence.length ∧
      ((evidence.zip d.evidence).all fun (recorded, derived) => holds (l.take seq) recorded derived) = true := by
  have e := checked_entry c h
  cases session with
  | none => simp [entryHolds] at e
  | some viewer =>
    simp only [entryHolds] at e
    split at e
    · rename_i d hd
      simp only [Bool.and_eq_true, decide_eq_true_eq] at e
      exact ⟨viewer, d, rfl, hd, e.1.1, e.1.2, e.2⟩
    · cases e

theorem zip_all {α β : Type} {p : α → β → Bool} {xs : List α} {ys : List β} (h : ((xs.zip ys).all fun (x, y) => p x y) = true) {i : Nat} {x : α} {y : β}
    (hx : xs[i]? = some x) (hy : ys[i]? = some y) : p x y = true :=
  List.all_eq_true.mp h (x, y) (List.mem_of_getElem? (i := i) (by simp [List.getElem?_zip_eq_some, hx, hy]))

/-- The fragments that a claim cites were in the ledger before it, with everything they rest on, and their text can be found if it is at hand. -/
theorem fragment_linked (c : checked read inside whole l = true) {id : Text} {f : Fragment} (h : fragment? (l.take seq) id = some f) :
    f.recorded (l.take seq) id ∧ textOf read ((l.take seq).take f.seq) f.text = read f.text := by
  obtain ⟨s, table, at_, row, st⟩ := fragment_records h
  have less : f.seq < seq := by
    have := (List.getElem?_eq_some_iff.mp at_).1
    simp only [List.length_take] at this; omega
  have at_ : l[f.seq]? = some ⟨s, .segmented f.snapshot f.text table⟩ := by rw [← at_, List.getElem?_take]; simp [less]
  have same : (l.take seq).take f.seq = l.take f.seq := by rw [List.take_take, Nat.min_eq_left (Nat.le_of_lt less)]
  have e := checked_entry c at_
  simp only [entryHolds, Bool.and_eq_true] at e
  have ex := extracted_records e.2
  rw [same] at st ⊢
  have le := Nat.le_of_lt less
  exact ⟨⟨records_take le st, records_take le ex, table, ⟨s, List.mem_of_getElem? (i := f.seq) (by rw [List.getElem?_take]; simp [less, at_])⟩, row⟩, textOf_recorded ex⟩

theorem citation_issued (c : checked read inside whole l = true) (h : l[seq]? = some ⟨session, .claim line evidence traces⟩) :
    ∃ viewer, session = some viewer ∧ evidence.length = line.markers.length ∧
      ∀ (i : Nat) m e, line.markers[i]? = some m → evidence[i]? = some e → Issued (l.take seq) viewer m.handle (.fragment e.fragment) := by
  obtain ⟨viewer, d, sv, hd, _, len, all⟩ := claim_holds c h
  have ⟨ok, clean, _, bound, _⟩ := derive_ok hd
  have ⟨len', each⟩ := mapM_some bound
  refine ⟨viewer, sv, by omega, fun i m e hm he => ?_⟩
  obtain ⟨x, hx⟩ : ∃ x, d.evidence[i]? = some x := List.getElem?_eq_some_iff.mpr ⟨(by have := (List.getElem?_eq_some_iff.mp he).1; omega), rfl⟩ |> fun p => ⟨_, p⟩
  have ⟨f, issued, _⟩ := bind_some ok (clean _ (marker_handle (List.mem_of_getElem? hm))) (each i m x hm hx)
  have same : e.fragment = x.1.fragment := by
    have := zip_all all he hx
    obtain ⟨x1, x2⟩ := x
    cases x2 with
    | none => simp only [holds, decide_eq_true_eq] at this; rw [this]
    | some u => cases u with
      | misfit => simp [holds] at this
      | cut => simp [holds] at this
      | noText => simp only [holds, Bool.and_eq_true, decide_eq_true_eq] at this; rw [← this.1]
  exact same ▸ issued

/-- What a claim that is not open says about places rests on texts that are at hand. -/
theorem at_hand {before : Ledger} {e : Evidence} {f : Fragment} {a : Anchor.Anchor} (closed : isOpen read before ⟨session, .claim line evidence traces⟩ = false) (mem : e ∈ evidence)
    (anchored : e.anchor = some a) (known : fragment? before e.fragment = some f) (found : textOf read (before.take f.seq) f.text = read f.text) : ∃ text, read f.text = some text := by
  simp only [isOpen, List.any_eq_false] at closed
  have := closed e mem
  simp only [anchored, Option.isSome_some, Bool.true_and, known, Option.any_some, found, Bool.not_eq_true, Option.isNone_eq_false_iff] at this
  exact Option.isSome_iff_exists.mp this

theorem words_from_source (c : checked read inside whole l = true) (h : l[seq]? = some ⟨session, .claim line evidence traces⟩) {i : Nat} {m : Marker} {e : Evidence}
    (hm : line.markers[i]? = some m) (he : evidence[i]? = some e) :
    ∃ f, fragment? (l.take seq) e.fragment = some f ∧ f.recorded (l.take seq) e.fragment ∧ (m.anchor = none → e.span = none ∧ e.quote = none) ∧
      ∀ a, m.anchor = some a → (isOpen read (l.take seq) ⟨session, .claim line evidence traces⟩ = false → ∃ text, read f.text = some text) ∧ ∃ span, e.span = some span ∧ f.span.start ≤ span.start ∧ span.start < span.stop ∧ span.stop ≤ f.span.stop ∧
        (∃ words, e.quote = some words ∧ words.length = span.stop - span.start ∧ agrees words a = true) ∧
        ∀ text, read f.text = some text → (m.quotes = true → whole e.fragment ⟨span.start - f.span.start, span.stop - f.span.start⟩ = true) ∧
          Anchor.locate (inside e.fragment) (slice text f.span) a = .ok ⟨span.start - f.span.start, span.stop - f.span.start⟩ ∧ ∀ words, e.quote = some words → words = slice text span := by
  obtain ⟨viewer, d, _, hd, _, len, all⟩ := claim_holds c h
  have ⟨ok, clean, _, bound, _⟩ := derive_ok hd
  have ⟨len', each⟩ := mapM_some bound
  obtain ⟨x, hx⟩ : ∃ x, d.evidence[i]? = some x := List.getElem?_eq_some_iff.mpr ⟨(by have := (List.getElem?_eq_some_iff.mp he).1; omega), rfl⟩ |> fun p => ⟨_, p⟩
  have ⟨f, _, known, anchor, quotes, cases_⟩ := bind_some ok (clean _ (marker_handle (List.mem_of_getElem? hm))) (each i m x hm hx)
  have good := zip_all all he hx
  obtain ⟨x, u⟩ := x
  have fitting {a : Anchor.Anchor} (e_ : e.fragment = x.fragment) (ha : e.anchor = some a) (ok : fits (l.take seq) e = true) :
      ∃ span, e.span = some span ∧ f.span.start ≤ span.start ∧ span.start < span.stop ∧ span.stop ≤ f.span.stop ∧
        ∃ words, e.quote = some words ∧ words.length = span.stop - span.start ∧ agrees words a = true := by
    simp only [fits, ha, e_, known] at ok
    split at ok <;> try contradiction
    rename_i a' s f' ha' hs hf'
    cases ha'; cases hf'
    simp only [Bool.and_eq_true, decide_eq_true_eq] at ok
    obtain ⟨words, hw⟩ := Option.isSome_iff_exists.mp ok.1.2
    have := ok.2; rw [hw] at this
    simp only [Option.all_some, Bool.and_eq_true, decide_eq_true_eq] at this
    exact ⟨s, hs, ok.1.1.1, ok.1.1.2.1, ok.1.1.2.2, words, hw, this.1, this.2⟩
  have hand {a : Anchor.Anchor} (known : fragment? (l.take seq) e.fragment = some f) (anchored : e.anchor = some a)
      (closed : isOpen read (l.take seq) ⟨session, .claim line evidence traces⟩ = false) : ∃ text, read f.text = some text :=
    at_hand closed (List.mem_of_getElem? he) anchored known (fragment_linked c known).2
  simp only at known anchor quotes cases_
  rcases cases_ with ⟨na, sp, qu, rfl⟩ | ⟨a, ha, none_, sp, qu, rfl⟩ | ⟨why, rfl, other⟩ | ⟨a, text, s, ha, hr, found, rfl, sp, qu, sentences⟩
  · simp only [holds, decide_eq_true_eq] at good; subst good
    exact ⟨f, known, (fragment_linked c known).1, fun _ => ⟨sp, qu⟩, fun a ha => by rw [na] at ha; cases ha⟩
  · simp only [holds, Bool.and_eq_true, decide_eq_true_eq] at good
    have fr : e.fragment = x.fragment := by rw [← good.1]
    refine ⟨f, fr ▸ known, (fragment_linked c (fr ▸ known)).1, fun na => (by rw [na] at ha; cases ha), fun a' ha' => ?_⟩
    rw [ha] at ha'; cases ha'
    have anchored : e.anchor = some a := by have : e.anchor = x.anchor := by rw [← good.1]
                                            rw [this, anchor, ha]
    have ⟨span, h₁, h₂, h₃, h₄, h₅⟩ := fitting fr anchored good.2
    exact ⟨hand (fr ▸ known) anchored, span, h₁, h₂, h₃, h₄, h₅, fun text t => by rw [← (fragment_linked c known).2, none_] at t; cases t⟩
  · cases why <;> simp_all [holds]
  · simp only [holds, decide_eq_true_eq] at good; subst good
    refine ⟨f, known, (fragment_linked c known).1, fun na => (by rw [na] at ha; cases ha), fun a' ha' => ?_⟩
    rw [ha] at ha'; cases ha'
    have fit := located_fits known (anchor.trans ha) found sp qu
    have ⟨span, h₁, h₂, h₃, h₄, h₅⟩ := fitting rfl (anchor.trans ha) fit
    refine ⟨hand known (anchor.trans ha), span, h₁, h₂, h₃, h₄, h₅, fun text' t => ?_⟩
    rw [← (fragment_linked c known).2, hr] at t; cases t
    rw [sp] at h₁; cases h₁
    have within : s.stop ≤ (slice text f.span).length := by
      cases a with
      | exact p => exact (Anchor.locate_exact found).2.1
      | range a b => have ⟨_, _, _, _, _, _, _⟩ := Anchor.locate_range found; omega
    refine ⟨fun q => by simpa using sentences q, by rw [found]; simp, fun words hw => ?_⟩
    rw [qu] at hw
    cases hw; exact slice_slice text f.span s within

theorem absence_searched (c : checked read inside whole l = true) (h : l[seq]? = some ⟨session, .claim line evidence traces⟩) :
    ∃ viewer, session = some viewer ∧ traces.length = line.traces.length ∧ ∀ (i : Nat) handle id, line.traces[i]? = some handle → traces[i]? = some id →
      Issued (l.take seq) viewer handle (.search id) ∧ ∃ s, Records (l.take seq) (.search id s) ∧ (∀ r ∈ s.registries, web r = false) ∧ s.answered ≠ [] := by
  obtain ⟨viewer, d, sv, hd, rfl, _, _⟩ := claim_holds c h
  have ⟨ok, clean, problems, _, found, looked, eq⟩ := derive_ok hd
  have ⟨len, each⟩ := mapM_some looked
  refine ⟨viewer, sv, by rw [eq]; simp [len], fun i handle id hh hi => ?_⟩
  rw [eq, List.getElem?_map, Option.map_eq_some_iff] at hi
  obtain ⟨⟨id', s⟩, hf, rfl⟩ := hi
  have looked := each i handle (id', s) hh hf
  have mem := List.mem_of_getElem? hh
  have ⟨issued, recorded⟩ := searchOf_some ok (clean _ (trace_handle mem)) looked
  refine ⟨issued, s, recorded, ?_⟩
  simp only [traceProblems, List.append_eq_nil_iff, List.filterMap_eq_nil_iff] at problems
  have here : (id', s) ∈ line.traces.filterMap (searchOf (l.take seq) viewer seq) := List.mem_filterMap.mpr ⟨handle, mem, looked⟩
  have one := problems.1 _ here
  have two := problems.2 _ here
  have none_ : s.web = false := by cases w : s.web <;> simp [w] at one ⊢
  refine ⟨fun r hr => by simpa using List.any_eq_false.mp none_ r hr, fun e => ?_⟩
  simp [none_, e] at two
end

/-! ## Without the texts -/

theorem holds_fewer {read read' : Text → Option Text} {inside : Text → Nat → Bool} {whole : Text → Span → Bool} {l : Ledger} {viewer : Text} {seq : Nat} (fewer : ∀ digest text, read' digest = some text → read digest = some text)
    (ok : consistent l = true) {m : Marker} (clean : handleProblem l viewer seq (m.handle, true) = none) (x : Evidence × Option Unplaced) (r : Evidence)
    (b : bind read inside whole l viewer seq m = some x) (h : holds l r x = true) : ∃ x', bind read' inside whole l viewer seq m = some x' ∧ holds l r x' = true := by
  have ⟨f, _, known, anchor, quotes, cases_⟩ := bind_some ok clean b
  -- the handle and the fragment do not depend on the texts
  have same : bind read' inside whole l viewer seq m = some (match m.anchor, textOf read' (l.take f.seq) f.text with
      | none, _ => ({ fragment := x.1.fragment, anchor := m.anchor, quotes := m.quotes, span := none, quote := none }, none)
      | some _, none => ({ fragment := x.1.fragment, anchor := m.anchor, quotes := m.quotes, span := none, quote := none }, some .noText)
      | some a, some text => match Anchor.locate (inside x.1.fragment) (slice text f.span) a with
        | .error why => ({ fragment := x.1.fragment, anchor := m.anchor, quotes := m.quotes, span := none, quote := none }, some (.misfit why))
        | .ok s => if m.quotes && !whole x.1.fragment s then ({ fragment := x.1.fragment, anchor := m.anchor, quotes := m.quotes, span := none, quote := none }, some .cut)
          else ({ fragment := x.1.fragment, anchor := m.anchor, quotes := m.quotes, span := some ⟨f.span.start + s.start, f.span.start + s.stop⟩, quote := some (slice (slice text f.span) s) }, none)) := by
    simp only [bind] at b ⊢
    split at b
    · rename_i id seen res
      obtain ⟨g, hg, eq⟩ := Option.map_eq_some_iff.mp b
      have : x.1.fragment = id := by
        split at eq
        · rw [← eq]
        · rw [← eq]
        · split at eq
          · rw [← eq]
          · split at eq <;> rw [← eq]
      subst this
      rw [known] at hg; cases hg
      simp only [known, Option.map_some]
      congr 1
    · cases b
  refine ⟨_, same, ?_⟩
  obtain ⟨x, u⟩ := x
  simp only at known anchor quotes cases_ same
  rcases cases_ with ⟨na, sp, qu, rfl⟩ | ⟨a, ha, none_, sp, qu, rfl⟩ | ⟨why, rfl, other⟩ | ⟨a, text, s, ha, hr, found, rfl, sp, qu, sentences⟩
  · simp only [na, holds, decide_eq_true_eq] at h ⊢
    subst h; cases r; simp_all
  · have : textOf read' (l.take f.seq) f.text = none := by
      cases t : textOf read' (l.take f.seq) f.text with
      | none => rfl
      | some text => rw [textOf_fewer fewer t] at none_; cases none_
    simp only [ha, this, holds, Bool.and_eq_true, decide_eq_true_eq] at h ⊢
    refine ⟨?_, h.2⟩
    rw [h.1]; cases x; simp_all
  · cases why <;> simp_all [holds]
  · simp only [holds, decide_eq_true_eq] at h
    subst h
    cases t : textOf read' (l.take f.seq) f.text with
    | some text' =>
      have := textOf_fewer fewer t; rw [hr] at this; cases this
      have uncut : (m.quotes && !whole r.fragment s) = false := by cases q : m.quotes <;> simp_all
      simp only [ha, found, uncut, Bool.false_eq_true, ite_false, holds, decide_eq_true_eq]
      cases r; simp_all
    | none =>
      simp only [ha, holds, Bool.and_eq_true, decide_eq_true_eq]
      exact ⟨by cases r; simp_all, located_fits known (anchor.trans ha) found sp qu⟩

theorem checked_fewer {read read' : Text → Option Text} {inside : Text → Nat → Bool} {whole : Text → Span → Bool} {l : Ledger} (fewer : ∀ digest text, read' digest = some text → read digest = some text)
    (h : checked read inside whole l = true) : checked read' inside whole l = true := by
  refine List.all_eq_true.mpr fun (e, seq) mem => ?_
  have one := List.all_eq_true.mp h (e, seq) mem
  obtain ⟨session, event⟩ := e
  simp only [entryHolds] at one ⊢
  split at one
  · exact one
  · rename_i line evidence traces viewer
    split at one
    · rename_i d hd
      simp only [Bool.and_eq_true, decide_eq_true_eq] at one
      have ⟨ok, clean, problems, bound, found, looked, eq⟩ := derive_ok hd
      have ⟨evidence', bound', len', all'⟩ := mapM_replace (g := bind read' inside whole (l.take seq) viewer seq)
        (fun m hm x r b hold => holds_fewer fewer ok (clean _ (marker_handle hm)) x r b hold) bound one.1.2 one.2
      have again : derive read' inside whole (l.take seq) seq viewer line = .ok { evidence := evidence', traces := found.map Prod.fst } := by
        simp only [derive, ok, Bool.not_true, Bool.false_eq_true, ite_false, List.filterMap_eq_nil_iff.mpr clean, problems, List.append_nil, bound', looked]
      simp only [again, Bool.and_eq_true, decide_eq_true_eq]
      exact ⟨⟨eq ▸ one.1.1, len'⟩, all'⟩
    · cases one
  · cases one
  · rfl

end Keraia.Claim

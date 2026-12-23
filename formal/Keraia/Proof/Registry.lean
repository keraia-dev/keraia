-- SPDX-License-Identifier: AGPL-3.0-only
import Keraia.Model.Registry

namespace Keraia.Registry

/-! ## One identifier -/

theorem firstPresent_mem : {ls : List Lookup} → {l : Lookup} → firstPresent ls = some l → l ∈ ls ∧ l ≠ .absent
  | [], _, h => by simp [firstPresent] at h
  | x :: r, l, h => by
    cases x with
    | absent => have := firstPresent_mem (ls := r) (by simpa [firstPresent] using h); exact ⟨by simp [this.1], this.2⟩
    | _ => simp [firstPresent] at h; subst h; simp

theorem resolve_found {d : DoiAnswers} {r : Record} (h : resolve d = .found r) : d.has r := by
  have out (e : resolve.handedOut d = .found r) : d.has r := by
    unfold resolve.handedOut at e; split at e
    · cases e
    · exact .inr (.inr (.inl e))
  have later (e : resolve.unlisted d = .found r) : d.has r := by
    unfold resolve.unlisted at e; split at e
    · cases e
    · exact out e
    · rename_i s; exact .inr (.inr (.inr (.inr (e ▸ s))))
  have or_later {l : Lookup} (e : (firstPresent [l]).getD (resolve.unlisted d) = .found r) : l = .found r ∨ d.has r := by
    cases f : firstPresent [l] with
    | some l' => rw [f] at e; simp at e; subst e; have := (firstPresent_mem f).1; simp at this; exact .inl this.symm
    | none => rw [f] at e; exact .inr (later e)
  simp only [resolve] at h
  split at h
  · split at h <;> simp_all [DoiAnswers.has]
  · split at h
    · cases h
    · cases h
    · rename_i why _
      cases f : firstPresent [d.crossref, d.datacite] with
      | some l => rw [f] at h; simp at h; subst h; have := (firstPresent_mem f).1; simp at this; rcases this with e | e <;> simp [DoiAnswers.has, e]
      | none => rw [f] at h; simp at h
    · exact (or_later h).elim .inl id
    · exact (or_later h).elim (.inr ∘ .inl) id
    · exact out h

theorem resolve_absent {d : DoiAnswers} (h : resolve d = .absent) : d.missing := by
  have out : resolve.handedOut d ≠ .absent := by
    unfold resolve.handedOut; split <;> simp_all
  have later {l : Lookup} (e : (firstPresent [l]).getD (resolve.unlisted d) = .absent) : d.successor matches .moved .absent := by
    cases f : firstPresent [l] with
    | some l' => rw [f] at e; exact absurd e (firstPresent_mem f).2
    | none =>
      rw [f] at e
      simp only [Option.getD_none] at e
      unfold resolve.unlisted at e; split at e
      · cases e
      · exact absurd e out
      · rename_i s; subst e; rw [s]
  unfold DoiAnswers.missing
  simp only [resolve] at h
  split at h
  · rename_i arxiv
    split at h
    · simp [arxiv, h]
    · simp [arxiv, h]
    · rename_i a _; exact absurd h a
  · rename_i arxiv
    have arxiv : d.arxiv = false := by simpa using arxiv
    split at h
    · cases h
    · rename_i m; simp [arxiv, m]
    · cases f : firstPresent [d.crossref, d.datacite] with
      | some l => rw [f] at h; exact absurd h (firstPresent_mem f).2
      | none => rw [f] at h; cases h
    · exact .inl ⟨arxiv, .inr (later h)⟩
    · exact .inl ⟨arxiv, .inr (later h)⟩
    · exact absurd h out

/-! ## Titles -/

theorem hits_mem {rs : List Record} {r : Record} (h : r ∈ hits rs) : r ∈ rs ∧ r.fit = .matches := by simpa [hits] using h

theorem searchOne_has {t : TitleAnswers} {r : Record} (h : r ∈ (searchOne t).records) : t.has r := by
  unfold TitleAnswers.has
  simp only [searchOne] at h
  split at h
  · simp at h
  · rename_i a first
    split at h
    · split at h
      · exact ⟨a, .inl first, by simp [fitting] at h; exact h.1⟩
      · rename_i b second
        simp only [List.mem_append] at h
        rcases h with h | h
        · exact ⟨a, .inl first, by simp [fitting] at h; exact h.1⟩
        · exact ⟨b, .inr (.inl second), by simp [fitting] at h; exact h.1⟩
    · exact ⟨a, .inl first, by simp [fitting] at h; exact h.1⟩

theorem together_records {all : List Search} {r : Record} : r ∈ (together all).records ↔ ∃ s ∈ all, r ∈ s.records := by
  induction all with
  | nil => simp [together]
  | cons s all ih => simp [together, ih]

theorem together_silence {all : List Search} (h : (together all).silence = none) : ∀ s ∈ all, s.silence = none := by
  induction all with
  | nil => simp
  | cons s all ih => simp only [together, Option.or_eq_none_iff] at h; simpa using ⟨h.1, ih h.2⟩

theorem together_closed {all : List Search} (h : (together all).open_ = false) : ∀ s ∈ all, s.open_ = false := by
  induction all with
  | nil => simp
  | cons s all ih => simp only [together, Bool.or_eq_false_iff] at h; simpa using ⟨h.1, ih h.2⟩

/-- Nobody has a record that fits. -/
theorem together_miss {all : List Search} (h : hits (together all).records = []) : ∀ s ∈ all, hits s.records = [] := by
  simp only [hits, List.filter_eq_nil_iff] at h ⊢
  exact fun s m r mr => h r (together_records.mpr ⟨s, m, mr⟩)

theorem search_has {ts : List TitleAnswers} {r : Record} (h : r ∈ (search ts).records) : ∃ t ∈ ts, t.has r := by
  obtain ⟨_, m, h⟩ := together_records.mp h
  obtain ⟨t, ht, rfl⟩ := List.mem_map.mp m
  exact ⟨t, ht, searchOne_has h⟩

theorem fitting_fits {a : Answer} {r : Record} (h : r ∈ fitting a) : r.fit ≠ .other := by simpa using (List.mem_filter.mp h).2

theorem searchOne_fits {t : TitleAnswers} {r : Record} (h : r ∈ (searchOne t).records) : r.fit ≠ .other := by
  simp only [searchOne] at h
  split at h
  · cases h
  · split at h
    · split at h
      · exact fitting_fits h
      · exact (List.mem_append.mp h).elim fitting_fits fitting_fits
    · exact fitting_fits h

theorem silenceOf_none {a : Answer} {rs : List Record} (h : silenceOf a rs = none) (miss : hits rs = []) : a.full := by
  simp only [silenceOf] at h
  split at h; · cases h
  rename_i answered
  split at h
  · rename_i complete; exact ⟨answered, by simpa [miss] using complete, h⟩
  · cases h

theorem half_has {t : TitleAnswers} {r : Record} (h : r ∈ (together (t.halves.map searchHalf)).records) : t.has r := by
  obtain ⟨_, m, h⟩ := together_records.mp h
  obtain ⟨a, ha, rfl⟩ := List.mem_map.mp m
  cases a with
  | none => simp [searchHalf] at h
  | some a => simp only [searchHalf, fitting, List.mem_filter] at h; exact ⟨a, .inr (.inr ha), h.1⟩

theorem hear_records {needed : Bool} {s : Search} : (hear needed s).records = s.records := by cases needed <;> rfl
theorem hear_open {needed : Bool} {s : Search} : (hear needed s).open_ = s.open_ := by cases needed <;> rfl

theorem withHalves_has {ts : List (Bool × TitleAnswers)} {s : Search} {r : Record} (h : r ∈ (withHalves s ts).records) : r ∈ s.records ∨ ∃ p ∈ ts, p.2.has r := by
  induction ts generalizing s with
  | nil => exact .inl h
  | cons p ts ih =>
    simp only [withHalves] at h
    split at h
    · rcases ih h with said | ⟨q, m, has⟩
      · obtain ⟨x, m, mr⟩ := together_records.mp said
        simp only [List.mem_cons, List.not_mem_nil, or_false] at m
        rcases m with e | e <;> rw [e] at mr
        · exact .inl mr
        · rw [hear_records] at mr; exact .inr ⟨p, by simp, half_has mr⟩
      · exact .inr ⟨q, by simp [m], has⟩
    · exact .inl h

theorem withHalves_fits {ts : List (Bool × TitleAnswers)} {s : Search} (h : ∀ r ∈ s.records, r.fit ≠ .other) : ∀ r ∈ (withHalves s ts).records, r.fit ≠ .other := by
  induction ts generalizing s with
  | nil => exact h
  | cons p ts ih =>
    simp only [withHalves]
    split
    · refine ih fun r m => ?_
      obtain ⟨x, mx, mr⟩ := together_records.mp m
      simp only [List.mem_cons, List.not_mem_nil, or_false] at mx
      rcases mx with e | e <;> rw [e] at mr
      · exact h r mr
      · rw [hear_records] at mr
        obtain ⟨_, mh, mr⟩ := together_records.mp mr
        obtain ⟨half, _, rfl⟩ := List.mem_map.mp mh
        cases half with
        | none => cases mr
        | some a => exact fitting_fits mr
    · exact h

/-- What was silent, open or there before the halves is so afterwards. -/
theorem withHalves_keeps {ts : List (Bool × TitleAnswers)} {s : Search} : ((withHalves s ts).silence = none → s.silence = none) ∧ ((withHalves s ts).open_ = false → s.open_ = false) ∧
    ((withHalves s ts).records = [] → s.records = []) := by
  induction ts generalizing s with
  | nil => simp [withHalves]
  | cons p ts ih =>
    simp only [withHalves]
    split
    · have ⟨a, b, c⟩ := @ih (together [s, hear p.1 (together (p.2.halves.map searchHalf))])
      refine ⟨fun h => together_silence (a h) _ (.head _), fun h => together_closed (b h) _ (.head _), fun h => ?_⟩
      have := c h
      simp only [together, List.append_eq_nil_iff] at this
      exact this.1
    · exact ⟨id, id, id⟩

/-- If nothing came of it, everybody was asked for the halves. -/
theorem withHalves_nothing {ts : List (Bool × TitleAnswers)} {s : Search} (quiet : (withHalves s ts).silence = none) (closed : (withHalves s ts).open_ = false)
    (nothing : (withHalves s ts).records = []) : ∀ p ∈ ts, p.1 = true → ∀ half ∈ p.2.halves, ∃ a, half = some a ∧ a.full ∧ fitting a = [] := by
  induction ts generalizing s with
  | nil => simp
  | cons p ts ih =>
    have ⟨_, open_, empty⟩ := @withHalves_keeps (p :: ts) s
    have go : (s.records.isEmpty && !s.open_) = true := by simp [open_ closed, empty nothing]
    simp only [withHalves, go, ite_true] at quiet closed nothing
    intro q m needed half mh
    rcases List.mem_cons.mp m with rfl | m
    · have ⟨a, b, c⟩ := @withHalves_keeps ts (together [s, hear q.1 (together (q.2.halves.map searchHalf))])
      have last : hear q.1 (together (q.2.halves.map searchHalf)) ∈ [s, hear q.1 (together (q.2.halves.map searchHalf))] := .tail _ (.head _)
      have mh := List.mem_map_of_mem (f := searchHalf) mh
      have quiet := together_silence (a quiet) _ last
      have closed := together_closed (b closed) _ last
      rw [needed] at quiet
      rw [hear_open] at closed
      have quiet := together_silence quiet _ mh
      have closed := together_closed closed _ mh
      have none_ : (searchHalf half).records = [] := List.eq_nil_iff_forall_not_mem.mpr fun r mr => by
        have : r ∈ (together [s, hear q.1 (together (q.2.halves.map searchHalf))]).records := together_records.mpr ⟨_, last, by rw [hear_records]; exact together_records.mpr ⟨_, mh, mr⟩⟩
        rw [c nothing] at this; cases this
      cases half with
      | none => simp [searchHalf] at closed
      | some a => exact ⟨a, rfl, silenceOf_none quiet (by simp only [searchHalf] at none_; simp [none_, hits]), none_⟩
    · exact ih quiet closed nothing q m needed half mh

theorem searchTitle_has {ht : Bool} {ts : List TitleAnswers} {r : Record} (h : r ∈ (searchTitle ht ts).records) : ∃ t ∈ ts, t.has r := by
  cases ht <;> simp [searchTitle] at h
  exact search_has h

/-- No silence, no open question and no hit: one answer is there in full, and all of it that fits was heard. -/
theorem searchOne_full {t : TitleAnswers} (quiet : (searchOne t).silence = none) (closed : (searchOne t).open_ = false) (miss : hits (searchOne t).records = []) :
    ∃ a, (t.first = some a ∨ t.second = some a) ∧ a.full ∧ ∀ r ∈ fitting a, r ∈ (searchOne t).records := by
  simp only [searchOne] at quiet closed miss ⊢
  split at quiet
  · simp_all
  · rename_i a first
    split at quiet
    · rename_i cond
      split at quiet
      · simp_all
      · rename_i b second
        simp only [first, cond, ite_true, second] at miss ⊢
        exact ⟨b, .inr rfl, silenceOf_none quiet miss, fun r m => by simp [m]⟩
    · rename_i cond
      simp only [first, cond, Bool.false_eq_true, ite_false] at miss ⊢
      exact ⟨a, .inl rfl, silenceOf_none quiet miss, fun _ m => m⟩

theorem hits_some {rs : List Record} (h : (hits rs).isEmpty = false) : ∃ r ∈ rs, r.fit = .matches := by
  cases x : hits rs with
  | nil => simp [x] at h
  | cons r _ => exact ⟨r, hits_mem (rs := rs) (r := r) (by rw [x]; simp)⟩

/-- Neither silent nor still to be asked. -/
theorem searchOne_answered {t : TitleAnswers} (quiet : (searchOne t).silence = none) (closed : (searchOne t).open_ = false) : t.answered := by
  have said {a : Answer} {rs : List Record} (h : silenceOf a rs = none) : a.silence = none ∧ a.unread = none ∧ (a.complete = true ∨ ∃ r ∈ rs, r.fit = .matches) := by
    unfold silenceOf at h; split at h
    · cases h
    · rename_i silent
      split at h
      · rename_i whole
        simp only [Bool.or_eq_true, Bool.not_eq_true'] at whole
        exact ⟨silent, h, whole.imp id hits_some⟩
      · cases h
  simp only [searchOne] at quiet closed
  split at quiet
  · simp_all
  · rename_i a first
    split at quiet
    · rename_i cond
      split at quiet
      · simp_all
      · rename_i b second
        have ⟨silent, unread, whole⟩ := said quiet
        refine ⟨b, .inr second, silent, unread, whole.imp id fun ⟨r, m, fit⟩ => ⟨r, ?_, fit⟩⟩
        rcases List.mem_append.mp m with m | m
        · simp only [Bool.and_eq_true] at cond
          have : r ∈ hits (fitting a) := List.mem_filter.mpr ⟨m, by simpa using fit⟩
          rw [List.isEmpty_iff.mp cond.1.1.1] at this; cases this
        · exact (List.mem_filter.mp m).1
    · have ⟨silent, unread, whole⟩ := said quiet
      exact ⟨a, .inl first, silent, unread, whole.imp id fun ⟨r, m, fit⟩ => ⟨r, (List.mem_filter.mp m).1, fit⟩⟩

/-- So the registry said "no". -/
theorem searchOne_no {t : TitleAnswers} (quiet : (searchOne t).silence = none) (closed : (searchOne t).open_ = false) (miss : hits (searchOne t).records = []) : t.saysNo := by
  have ⟨a, said, full, heard⟩ := searchOne_full quiet closed miss
  refine ⟨a, said, full, fun r m fit => ?_⟩
  have : r ∈ hits (searchOne t).records := List.mem_filter.mpr ⟨heard r (List.mem_filter.mpr ⟨m, by simp [fit]⟩), by simp [fit]⟩
  rw [miss] at this; cases this

theorem search_no {ts : List TitleAnswers} (quiet : (search ts).silence = none) (closed : (search ts).open_ = false) (miss : hits (search ts).records = []) : ∀ t ∈ ts, t.saysNo :=
  fun _ m => have m := List.mem_map_of_mem m; searchOne_no (together_silence quiet _ m) (together_closed closed _ m) (together_miss miss _ m)

theorem best_mem {rs : List Record} {r : Record} (h : best rs = some r) : r ∈ rs := by
  have go : ∀ (rs : List Record) (found : Option Record), (rs.foldl (init := found) fun found r => match found with | some b => if b.score < r.score then some r else some b | none => some r) = some r →
      r ∈ rs ∨ found = some r := by
    intro rs
    induction rs with
    | nil => intro found h; exact .inr h
    | cons x rs ih =>
      intro found h
      rcases ih _ h with m | e
      · exact .inl (by simp [m])
      · simp only at e
        split at e
        · split at e
          · cases e; exact .inl (by simp)
          · exact .inr e
        · cases e; exact .inl (by simp)
  exact (go rs none h).resolve_right (by simp)

theorem best_none {rs : List Record} (h : best rs = none) : rs = [] := by
  have go : ∀ (rs : List Record) (b : Record), (rs.foldl (init := some b) fun found r => match found with | some b => if b.score < r.score then some r else some b | none => some r) ≠ none := by
    intro rs
    induction rs with
    | nil => simp
    | cons x rs ih => intro b; simp only [List.foldl_cons]; split <;> exact ih _
  cases rs with
  | nil => rfl
  | cons x rs => exact absurd h (go rs x)

/-- There is a record that fits and is no copy. -/
def Original (rs : List Record) : Prop := ∃ r ∈ rs, r.fit = .matches ∧ r.isCopy = false

/-- A pass rests on a record that fits, and that is no copy, or nobody was silent. Or it comes later. -/
theorem step_pass {s : Search} {enough : Bool} {next : Outcome} (h : step s enough next = .pass) :
    ((∃ r ∈ s.records, r.fit = .matches) ∧ enough = true ∧ (Original s.records ∨ s.silence = none ∧ s.open_ = false)) ∨ next = .pass := by
  simp only [step] at h
  split at h; · cases h
  rename_i closed
  split at h
  · rename_i hit
    simp only [Bool.and_eq_true, Bool.not_eq_true'] at hit
    refine .inl ⟨hits_some hit.2, hit.1, ?_⟩
    unfold accept at h
    split at h
    · split at h; · cases h
      rename_i original
      cases b : best (hits s.records) with
      | none => have := best_none b; simp [this] at hit
      | some r => have ⟨m, fit⟩ := hits_mem (best_mem b); exact .inl ⟨r, m, fit, by simpa [b] using original⟩
    · rename_i quiet; exact .inr ⟨quiet, by simpa using closed⟩
  · exact .inr h

theorem step_fail {s : Search} {enough : Bool} {next : Outcome} {why : Reason} (h : step s enough next = .fail why) : s.open_ = false ∧ (enough = true → hits s.records = []) ∧ next = .fail why := by
  simp only [step] at h
  split at h; · cases h
  split at h
  · unfold accept at h; split at h
    · split at h <;> cases h
    · cases h
  rename_i closed miss
  exact ⟨by simpa using closed, fun yes => by simpa [yes] using miss, h⟩

/-! ## An entry -/

theorem viaEarlier_found {a b : Record} (h : viaEarlier a = .found b) : a = b ∨ (a.earlier = .answered true ∧ b.fit = .matches) := by
  unfold viaEarlier at h
  split at h <;> try contradiction
  · cases h; exact .inl rfl
  · rename_i fits e
    cases fits <;> simp at h
    · exact .inl h
    · exact .inr ⟨e, by rw [← h]⟩

/-- What the case distinction of `identifyById` starts from. -/
theorem lookup_cases {ls : List Lookup} (open_ : ls.any (·.isOpen) = false) (absent : ls.any (·.isAbsent) = false) :
    ∀ l ∈ ls, (∃ r, l = .found r) ∨ ∃ why, l = .silent why := by
  intro l h
  have a := List.any_eq_false.mp open_ l h
  have b := List.any_eq_false.mp absent l h
  cases l <;> simp_all [Lookup.isOpen, Lookup.isAbsent]

theorem viaEarlier_present (r : Record) : (viaEarlier r).isAbsent = false := by unfold viaEarlier; split <;> rfl

theorem record_found {l : Lookup} {r : Record} (h : l.record? = some r) : l = .found r := by
  cases l <;> simp [Lookup.record?] at h
  rw [h]

theorem worst_pass {all : List Outcome} (h : worst all = .pass) : ∀ o ∈ all, o = .pass := by
  intro o mem
  simp only [worst] at h
  cases f : all.find? (·.verdict = .fail) with
  | some x =>
    have := List.find?_some f
    simp only [f, Option.some_or, Option.getD_some] at h
    subst h; simp [Outcome.verdict] at this
  | none =>
    cases g : all.find? (·.verdict = .inconclusive) with
    | some x =>
      have := List.find?_some g
      simp only [f, g, Option.none_or, Option.getD_some] at h
      subst h; simp [Outcome.verdict] at this
    | none =>
      have a := List.find?_eq_none.mp f o mem
      have b := List.find?_eq_none.mp g o mem
      cases o <;> simp_all [Outcome.verdict]

theorem worst_fail {all : List Outcome} {why : Reason} (h : worst all = .fail why) : .fail why ∈ all := by
  simp only [worst] at h
  cases f : all.find? (·.verdict = .fail) with
  | some x => simp only [f, Option.some_or, Option.getD_some] at h; subst h; exact List.mem_of_find?_eq_some f
  | none =>
    cases g : all.find? (·.verdict = .inconclusive) with
    | some x =>
      have := List.find?_some g
      simp only [f, g, Option.none_or, Option.getD_some] at h
      subst h; simp [Outcome.verdict] at this
    | none => simp [f, g] at h

theorem title_hit {ht : Bool} {titles : List TitleAnswers} (e : (hits (searchTitle ht titles).records).isEmpty = false) : ∃ t ∈ titles, ∃ r, t.has r ∧ r.fit = .matches := by
  cases x : hits (searchTitle ht titles).records with
  | nil => simp [x] at e
  | cons r _ =>
    have ⟨m, fit⟩ := hits_mem (rs := (searchTitle ht titles).records) (r := r) (by rw [x]; simp)
    have ⟨t, ht, has⟩ := searchTitle_has m
    exact ⟨t, ht, r, has, fit⟩

theorem volume_found {l : Lookup} (h : l.record?.any (·.isVolume) = true) : ∃ r, l = .found r ∧ r.isVolume = true := by
  cases l <;> simp [Lookup.record?] at h
  exact ⟨_, rfl, h⟩

theorem witnesses_everybody {e : Entry} {t : TitleAnswers} (h : t ∈ e.witnesses) : t ∈ e.everybody := by
  simp only [Entry.witnesses, Entry.everybody, Entry.asked, List.mem_cons, List.not_mem_nil, or_false, List.map_cons] at h ⊢
  grind

theorem asked_everybody {e : Entry} {p : Bool × TitleAnswers} (h : p ∈ e.asked) : p.2 ∈ e.everybody := .tail _ (List.mem_map_of_mem h)

/-! ### One registry after another -/

/-- `s'` is `s` and everything that these registries said. -/
structure Heard (s : Search) (ts : List (Bool × TitleAnswers)) (s' : Search) : Prop where
  records : ∀ r, r ∈ s'.records ↔ r ∈ s.records ∨ ∃ p ∈ ts, r ∈ (searchOne p.2).records
  quiet : s'.silence = none → s.silence = none ∧ ∀ p ∈ ts, p.1 = true → (searchOne p.2).silence = none
  closed : s'.open_ = false → s.open_ = false ∧ ∀ p ∈ ts, (searchOne p.2).open_ = false

theorem heard_next {s s' : Search} {p : Bool × TitleAnswers} {ts : List (Bool × TitleAnswers)} (h : Heard (together [s, hear p.1 (searchOne p.2)]) ts s') : Heard s (p :: ts) s' where
  records r := by
    rw [h.records r]
    simp only [together, List.append_nil, List.mem_append, hear_records, List.mem_cons, exists_eq_or_imp, or_assoc]
  quiet q := by
    have ⟨a, b⟩ := h.quiet q
    refine ⟨together_silence a _ (.head _), fun x m needed => ?_⟩
    rcases List.mem_cons.mp m with rfl | m
    · have := together_silence a (hear x.1 (searchOne x.2)) (.tail _ (.head _)); rw [needed] at this; exact this
    · exact b x m needed
  closed c := by
    have ⟨a, b⟩ := h.closed c
    refine ⟨together_closed a _ (.head _), fun x m => ?_⟩
    rcases List.mem_cons.mp m with rfl | m
    · have := together_closed a (hear x.1 (searchOne x.2)) (.tail _ (.head _)); rwa [hear_open] at this
    · exact b x m

theorem inTurn_pass {next : Search → Outcome} {ts : List (Bool × TitleAnswers)} {s : Search} (h : inTurn next s ts = .pass) :
    ((∃ r, r.fit = .matches ∧ (r ∈ s.records ∨ ∃ p ∈ ts, r ∈ (searchOne p.2).records)) ∧
      ((∃ r, (r.fit = .matches ∧ r.isCopy = false) ∧ (r ∈ s.records ∨ ∃ p ∈ ts, r ∈ (searchOne p.2).records)) ∨ ∃ s', Heard s ts s' ∧ s'.silence = none ∧ s'.open_ = false)) ∨
    ∃ s', Heard s ts s' ∧ next s' = .pass := by
  induction ts generalizing s with
  | nil => exact .inr ⟨s, ⟨by simp, by simp, by simp⟩, h⟩
  | cons p ts ih =>
    have here {r : Record} (m : r ∈ (together [s, hear p.1 (searchOne p.2)]).records) : r ∈ s.records ∨ r ∈ (searchOne p.2).records := by
      simpa [together, hear_records] using m
    have later {q : Record → Prop} : (∃ r, q r ∧ (r ∈ (together [s, hear p.1 (searchOne p.2)]).records ∨ ∃ x ∈ ts, r ∈ (searchOne x.2).records)) → ∃ r, q r ∧ (r ∈ s.records ∨ ∃ x ∈ p :: ts, r ∈ (searchOne x.2).records) := by
      rintro ⟨r, fit, m | ⟨x, mx, m⟩⟩
      · exact ⟨r, fit, (here m).imp_right fun m => ⟨p, by simp, m⟩⟩
      · exact ⟨r, fit, .inr ⟨x, by simp [mx], m⟩⟩
    rcases step_pass h with ⟨⟨r, m, fit⟩, enough, why⟩ | h
    · refine .inl ⟨later ⟨r, fit, .inl m⟩, ?_⟩
      rcases why with ⟨r, m, fit, original⟩ | quiet
      · exact .inl (later ⟨r, ⟨fit, original⟩, .inl m⟩)
      cases ts with
      | nil => exact .inr ⟨_, heard_next ⟨by simp, by simp, by simp⟩, quiet⟩
      | cons x ts =>
        simp only [List.isEmpty_cons, Bool.false_or, Bool.and_eq_true, Option.any_eq_true, Bool.not_eq_true'] at enough
        obtain ⟨_, r, b, original⟩ := enough
        have ⟨m, fit⟩ := hits_mem (best_mem b)
        exact .inl (later ⟨r, ⟨fit, original⟩, .inl m⟩)
    · rcases ih h with ⟨some_, why⟩ | ⟨s', heard, h⟩
      · exact .inl ⟨later some_, why.imp later fun ⟨s', heard, quiet⟩ => ⟨s', heard_next heard, quiet⟩⟩
      · exact .inr ⟨s', heard_next heard, h⟩

/-- If it does not end before, everybody was heard, and nobody has the work. -/
theorem inTurn_fail {next : Search → Outcome} {ts : List (Bool × TitleAnswers)} {s : Search} {why : Reason} (some_ : ts ≠ []) (h : inTurn next s ts = .fail why) :
    ∃ s', Heard s ts s' ∧ s'.open_ = false ∧ hits s'.records = [] ∧ next s' = .fail why := by
  induction ts generalizing s with
  | nil => exact absurd rfl some_
  | cons p ts ih =>
    have ⟨closed, miss, h⟩ := step_fail h
    cases ts with
    | nil => exact ⟨_, heard_next ⟨by simp, by simp, by simp⟩, closed, miss rfl, h⟩
    | cons q ts =>
      have ⟨s', heard, rest⟩ := ih (by simp) h
      exact ⟨s', heard_next heard, rest⟩

theorem asked_some {e : Entry} : e.asked ≠ [] := by simp [Entry.asked]

/-- Everything that was heard of a title was said by a registry. -/
theorem heard_has {e : Entry} {s : Search} (heard : Heard {} e.asked s) {r : Record} (h : r ∈ s.records) : e.has r := by
  rcases (heard.records r).mp h with h | ⟨p, m, h⟩
  · cases h
  · exact .inr ⟨p.2, asked_everybody m, searchOne_has h⟩

theorem all_has {e : Entry} {s : Search} (heard : Heard {} e.asked s) {r : Record} (h : r ∈ (withHalves s e.asked).records) : e.has r := by
  rcases withHalves_has h with h | ⟨p, m, has⟩
  · exact heard_has heard h
  · exact .inr ⟨p.2, asked_everybody m, has⟩

theorem convict_not_pass {seen : List Record} {r : Record} : convict seen r ≠ .pass := by
  unfold convict; split <;> exact fun h => by cases h

/-- Only a record whose people stand in another order needs two registries. -/
theorem convict_fail {seen : List Record} {r : Record} {why : Reason} (h : convict seen r = .fail why) : why = reasonOf r.fit ∧ (r.reordered = false ∨ orderAgreed seen = true) := by
  unfold convict at h
  split at h; · cases h
  rename_i sure
  refine ⟨(Outcome.fail.inj h).symm, ?_⟩
  cases x : r.reordered <;> simp_all

theorem withoutHit_not_pass {e : Entry} {s : Search} : withoutHit e s ≠ .pass := by
  intro h
  simp only [withoutHit] at h
  have {o : Option Record} : (match o with | some r => convict s.records r | none => .fail t!"not_found") ≠ .pass := by
    cases o
    · exact fun h => by cases h
    · exact convict_not_pass
  split at h
  · split at h
    · cases h
    · exact this h
  split at h; · cases h
  split at h; · cases h
  split at h; · cases h
  split at h <;> first | exact this h | cases h

/-- Under its first title an article passes only by the link of a record of arXiv. -/
theorem underFirstTitle_pass {e : Entry} {r : Record} (h : underFirstTitle e.firstTitle r = some .pass) : e.renamed r := by
  unfold underFirstTitle at h
  split at h; · cases h
  rename_i title
  split at h
  · rename_i preprint found
    split at h
    · rename_i link
      obtain ⟨t, ht, has⟩ := searchTitle_has (List.mem_of_find?_eq_some found)
      simp only [List.mem_singleton] at ht; subst ht
      exact ⟨by simpa using title, preprint, has, by simpa using List.find?_some found, link⟩
    · cases h
  · obtain ⟨_, _, e⟩ := Option.map_eq_some_iff.mp h; cases e

theorem underFirstTitle_not_fail {arxiv : Search} {r : Record} {why : Reason} : underFirstTitle arxiv r ≠ some (.fail why) := by
  intro h
  unfold underFirstTitle at h
  split at h; · cases h
  split at h
  · split at h <;> cases h
  · obtain ⟨_, _, e⟩ := Option.map_eq_some_iff.mp h; cases e

theorem nearest_mem {s : Search} {r : Record} (h : s.nearest = some r) : r ∈ s.records := (List.mem_filter.mp (best_mem h)).1

theorem byFirstTitle_pass {e : Entry} {s : Search} (h : byFirstTitle e s = .pass) : ∃ r ∈ s.records, e.renamed r := by
  unfold byFirstTitle at h
  split at h
  · rename_i r near
    split at h; · cases h
    cases u : underFirstTitle e.firstTitle r with
    | some o => rw [u] at h; cases h; exact ⟨r, nearest_mem near, underFirstTitle_pass u⟩
    | none => rw [u] at h; exact absurd h withoutHit_not_pass
  · exact absurd h withoutHit_not_pass

theorem byFirstTitle_fail {e : Entry} {s : Search} {why : Reason} (h : byFirstTitle e s = .fail why) : withoutHit e s = .fail why := by
  unfold byFirstTitle at h
  split at h
  · rename_i r near
    split at h; · cases h
    cases u : underFirstTitle e.firstTitle r with
    | some o => rw [u] at h; cases h; exact absurd u underFirstTitle_not_fail
    | none => rw [u] at h; exact h
  · exact h

theorem firstVersion_pass {e : Entry} {s : Search} (h : byFirstVersion e s = .pass) : ∃ r ∈ s.records, r.earlier = .answered true ∨ e.renamed r := by
  unfold byFirstVersion at h
  split at h
  · cases h
  · cases h
  · rename_i early
    obtain ⟨r, found, early⟩ := Option.map_eq_some_iff.mp early
    exact ⟨r, List.mem_of_find?_eq_some found, .inl early⟩
  · have ⟨r, m, renamed⟩ := byFirstTitle_pass h; exact ⟨r, m, .inr renamed⟩

theorem firstVersion_fail {e : Entry} {s : Search} {why : Reason} (h : byFirstVersion e s = .fail why) : withoutHit e s = .fail why := by
  unfold byFirstVersion at h
  split at h
  · cases h
  · cases h
  · cases h
  · exact byFirstTitle_fail h

theorem byTitle_pass {e : Entry} (h : identifyByTitle e = .pass) :
    (∃ r, (r.agrees ∨ e.renamed r) ∧ e.has r) ∧ ((∃ r, e.has r ∧ ((r.fit = .matches ∧ r.isCopy = false) ∨ r.earlier = .answered true ∨ e.renamed r)) ∨ ∀ t ∈ e.judges, t.answered) := by
  have quiet {s : Search} (heard : Heard {} e.asked s) (quiet : s.silence = none ∧ s.open_ = false) : ∀ t ∈ e.judges, t.answered := fun t judge => by
    obtain ⟨p, mp, rfl⟩ := List.mem_map.mp judge
    obtain ⟨asked, needed⟩ := List.mem_filter.mp mp
    exact searchOne_answered ((heard.quiet quiet.1).2 p asked needed) ((heard.closed quiet.2).2 p asked)
  have said {r : Record} : r ∈ ({} : Search).records ∨ (∃ p ∈ e.asked, r ∈ (searchOne p.2).records) → e.has r
    | .inl m => by cases m
    | .inr ⟨p, mp, m⟩ => .inr ⟨p.2, asked_everybody mp, searchOne_has m⟩
  unfold identifyByTitle at h
  split at h
  · rcases inTurn_pass h with ⟨⟨r, fit, m⟩, why⟩ | ⟨s, heard, h⟩
    · exact ⟨⟨r, .inl (.inl fit), said m⟩, why.imp (fun ⟨r, original, m⟩ => ⟨r, said m, .inl original⟩) fun ⟨_, heard, q⟩ => quiet heard q⟩
    · rcases step_pass h with ⟨⟨r, m, fit⟩, _, why⟩ | h
      · exact ⟨⟨r, .inl (.inl fit), all_has heard m⟩, why.imp (fun ⟨r, m, original⟩ => ⟨r, all_has heard m, .inl original⟩) fun q => quiet heard ⟨withHalves_keeps.1 q.1, withHalves_keeps.2.1 q.2⟩⟩
      · have ⟨r, m, early⟩ := firstVersion_pass h
        exact ⟨⟨r, early.imp_left .inr, all_has heard m⟩, .inl ⟨r, all_has heard m, .inr early⟩⟩
  · cases h

/-- What counts as the work among the records of identifiers is one of them, as it is or as its first version was. -/
theorem known_agrees {records : List Record} {p : Record → Bool} {x : Record} (h : x ∈ hits (hits records ++ ((records.filter p).map viaEarlier).filterMap (·.record?))) :
    ∃ r ∈ records, r.agrees ∧ r.titles = x.titles ∧ r.authors = x.authors := by
  have ⟨m, fit⟩ := hits_mem h
  rcases List.mem_append.mp m with m | m
  · exact ⟨x, (hits_mem m).1, .inl fit, rfl, rfl⟩
  · obtain ⟨_, later, found⟩ := List.mem_filterMap.mp m
    obtain ⟨r, m, rfl⟩ := List.mem_map.mp later
    refine ⟨r, (List.mem_filter.mp m).1, ?_⟩
    have found := record_found found
    simp only [viaEarlier] at found
    split at found
    · cases found; exact ⟨.inl fit, rfl, rfl⟩
    · cases found
    · cases found
    · rename_i fits early
      cases fits <;> simp only [Lookup.found.injEq, ite_true, Bool.false_eq_true, ite_false] at found <;> subst found
      · exact ⟨.inl fit, rfl, rfl⟩
      · exact ⟨.inr early, rfl, rfl⟩

/-- Every identifier of an entry that passes has a record that is the work, that of a volume, a form of the work under another identifier, or differs only where another registry agrees with the entry. -/
theorem byId_pass {e : Entry} (h : identifyById e = .pass) :
    ∀ d ∈ e.identifiers, ∃ r, resolve d = .found r ∧ (r.agrees ∨ r.isVolume = true ∨ (∃ d' ∈ e.identifiers, ∃ r', resolve d' = .found r' ∧ r'.agrees ∧ (linked r' r = true ∨ oneWork r' r = true)) ∨
      (r.fit ≠ .other ∧ sibling (hits e.titles.records) r = false ∧ ((∃ t ∈ e.everybody, ∃ r', t.has r' ∧ r'.fit = .matches ∧ (r.close = true → linked r' r = true)) ∨ e.renamed r))) := by
  intro d hd
  have mem := List.mem_map_of_mem (f := resolve) hd
  simp only [identifyById] at h
  split at h; · cases h
  rename_i noOpen
  split at h
  · rename_i volumes
    have := List.all_eq_true.mp volumes _ mem
    have ⟨r, found, volume⟩ := volume_found this
    exact ⟨r, found, .inr (.inl volume)⟩
  split at h; · cases h
  rename_i closed
  split at h; · split at h <;> cases h
  rename_i noAbsent
  simp only [Bool.not_eq_true] at noOpen noAbsent
  simp only [Bool.or_eq_true, not_or, Bool.not_eq_true] at closed
  have all := worst_pass h
  rcases lookup_cases noOpen noAbsent _ mem with ⟨r, eq⟩ | ⟨why, eq⟩
  · refine ⟨r, eq, ?_⟩
    by_cases volume : r.isVolume = true
    · exact .inr (.inl volume)
    generalize hrs : ((e.identifiers.map resolve).filterMap (·.record?)).filter (!·.isVolume) = records at *
    have record : r ∈ records := by
      rw [← hrs]; exact List.mem_filter.mpr ⟨List.mem_filterMap.mpr ⟨_, mem, by rw [eq]; rfl⟩, by simpa using volume⟩
    by_cases fit : r.fit = .matches
    · exact .inl (.inl fit)
    have under {r' : Record} (m : r' ∈ records) : ∃ d' ∈ e.identifiers, resolve d' = .found r' := by
      rw [← hrs] at m
      obtain ⟨l', hl', e'⟩ := List.mem_filterMap.mp (List.mem_filter.mp m).1
      obtain ⟨d', hd', rfl⟩ := List.mem_map.mp hl'
      exact ⟨d', hd', record_found e'⟩
    by_cases link : (hits records).any (linked · r) = true
    · obtain ⟨r', m', l⟩ := List.any_eq_true.mp link
      have ⟨m', fit'⟩ := hits_mem m'
      have ⟨d', hd', found'⟩ := under m'
      exact .inr (.inr (.inl ⟨d', hd', r', found', .inl fit', .inl l⟩))
    have other := List.mem_map_of_mem (f := viaEarlier) (List.mem_filter.mpr ⟨record, by simpa [fit] using link⟩ : r ∈ records.filter fun r => decide (r.fit ≠ .matches) && !(hits records).any (linked · r))
    have notOpen := List.any_eq_false.mp closed.1.1 _ other
    cases v : viaEarlier r with
    | found r' =>
      rcases viaEarlier_found v with rfl | ⟨early, _⟩
      · by_cases same : (hits (hits records ++ ((records.filter fun r => decide (r.fit ≠ .matches) && !(hits records).any (linked · r)).map viaEarlier).filterMap (·.record?))).any (oneWork · r) = true
        · obtain ⟨x, mx, one⟩ := List.any_eq_true.mp same
          have ⟨r', m', agrees, titles, authors⟩ := known_agrees mx
          have ⟨d', hd', found'⟩ := under m'
          exact .inr (.inr (.inl ⟨d', hd', r', found', agrees, .inr (by simpa only [oneWork, Record.sameTitle, titles, authors] using one)⟩))
        have := all _ (List.mem_append_left _ (List.mem_map_of_mem (List.mem_filter.mpr ⟨List.mem_append_right _ (List.mem_filterMap.mpr ⟨_, other, by rw [v]; rfl⟩),
          by rw [Bool.and_eq_true]; exact ⟨by simpa using fit, by simpa only [Bool.not_eq_true, Bool.not_eq_true'] using same⟩⟩)))
        simp only [judge] at this
        split at this; · cases this
        rename_i alone
        split at this
        · rename_i kind
          split at this
          · rename_i hit
            obtain ⟨r', m, close⟩ := List.any_eq_true.mp hit
            have ⟨m, fits⟩ := hits_mem m
            have ⟨t, ht, has⟩ := searchTitle_has m
            exact .inr (.inr (.inr ⟨kind, by simpa using alone, .inl ⟨t, witnesses_everybody ht, r', has, fits, fun title => by simpa [title] using close⟩⟩))
          · split at this
            · rename_i first
              subst this
              exact .inr (.inr (.inr ⟨kind, by simpa using alone, .inr (underFirstTitle_pass first)⟩))
            split at this; · cases this
            split at this
            · cases this
            · exact absurd this convict_not_pass
        · split at this <;> cases this
      · exact .inl (.inr early)
    | silent why =>
      have := all _ (List.mem_append_right _ (List.mem_map_of_mem (List.mem_append_left _ (List.mem_filterMap.mpr ⟨_, List.mem_append_right _ other, by rw [v]; rfl⟩))))
      cases this
    | «open» => rw [v] at notOpen; exact absurd rfl notOpen
    | absent => have := viaEarlier_present r; rw [v] at this; cases this
  · have := all _ (List.mem_append_right _ (List.mem_map_of_mem (List.mem_append_left _ (List.mem_filterMap.mpr ⟨_, List.mem_append_left _ mem, by rw [eq]; rfl⟩))))
    cases this

theorem identifiers_all {e : Entry} {d : DoiAnswers} (h : d ∈ e.identifiers) : d ∈ e.all := by
  unfold Entry.all
  by_cases none_ : e.stated.isEmpty = true
  · simp only [Entry.identifiers, none_, ite_true] at h
    simp [(List.mem_filter.mp h).1]
  · simp only [Entry.identifiers, none_] at h
    rcases List.mem_append.mp h with h | h
    · simp [h]
    · obtain ⟨readings, m, found⟩ := List.mem_filterMap.mp h
      have : d ∈ e.links.flatten := List.mem_flatten.mpr ⟨readings, m, List.mem_of_find?_eq_some found⟩
      simp [this]

theorem pass_every_identifier {e : Entry} (h : identify e = .pass) : ∀ d ∈ e.identifiers, ∃ r, resolve d = .found r ∧
    (r.agrees ∨ r.isVolume = true ∨ (∃ d' ∈ e.identifiers, ∃ r', resolve d' = .found r' ∧ r'.agrees ∧ (linked r' r = true ∨ oneWork r' r = true)) ∨
      (r.fit ≠ .other ∧ sibling (hits e.titles.records) r = false ∧ ((∃ t ∈ e.everybody, ∃ r', t.has r' ∧ r'.fit = .matches ∧ (r.close = true → linked r' r = true)) ∨ e.renamed r))) := by
  intro d hd
  simp only [identify] at h
  split at h; · cases h
  split at h
  · rename_i none_; simp only [List.isEmpty_iff] at none_; rw [none_] at hd; cases hd
  · exact byId_pass h d hd

theorem untitled_is_one_work {e : Entry} (h : identify e = .pass) (untitled : e.hasTitle = false) {d d' : DoiAnswers} (hd : d ∈ e.identifiers) (hd' : d' ∈ e.identifiers)
    {r r' : Record} (found : resolve d = .found r) (fit : r.fit = .matches) (found' : resolve d' = .found r') (fit' : r'.fit = .matches) :
    ∃ d₀ ∈ e.identifiers, ∃ first, resolve d₀ = .found first ∧ r.tied first ∧ r'.tied first := by
  have matched {d : DoiAnswers} {r : Record} (hd : d ∈ e.identifiers) (found : resolve d = .found r) (fit : r.fit = .matches) :
      r ∈ hits (((e.identifiers.map resolve).filterMap (·.record?)).filter (!·.isVolume)) :=
    List.mem_filter.mpr ⟨List.mem_filter.mpr ⟨List.mem_filterMap.mpr ⟨_, List.mem_map_of_mem hd, by rw [found]; rfl⟩, by simp [Record.isVolume, fit]⟩, by simp [fit]⟩
  simp only [identify] at h
  split at h; · cases h
  split at h
  · rename_i none_; simp only [List.isEmpty_iff] at none_; rw [none_] at hd; cases hd
  simp only [identifyById] at h
  split at h; · cases h
  split at h
  · rename_i volumes
    have ⟨v, foundv, volume⟩ := volume_found (List.all_eq_true.mp volumes _ (List.mem_map_of_mem hd))
    rw [found] at foundv; cases foundv
    simp [Record.isVolume, fit] at volume
  split at h; · cases h
  split at h; · split at h <;> cases h
  have all := worst_pass h
  have mem := matched hd found fit
  have mem' := matched hd' found' fit'
  generalize hrs : hits (((e.identifiers.map resolve).filterMap (·.record?)).filter (!·.isVolume)) = records at all mem mem'
  cases records with
  | nil => cases mem
  | cons first rest =>
    have tied : ∀ x ∈ first :: rest, x.tied first := by
      by_cases one : ofOneWork (first :: rest) = true
      · intro x m
        rcases List.mem_cons.mp m with rfl | m
        · exact .inl rfl
        · have := List.all_eq_true.mp one x m
          simp only [Bool.or_eq_true] at this
          exact .inr this
      · have := all (.inconclusive ambiguous) (List.mem_append_right _ (List.mem_map_of_mem (List.mem_append_right _ (by simp [untitled, one]))))
        cases this
    have ⟨m, _⟩ := hits_mem (r := first) (hrs ▸ List.mem_cons_self)
    obtain ⟨l, hl, e'⟩ := List.mem_filterMap.mp (List.mem_filter.mp m).1
    obtain ⟨d₀, h₀, rfl⟩ := List.mem_map.mp hl
    exact ⟨d₀, h₀, first, record_found e', tied _ mem, tied _ mem'⟩

/-- Volumes alone name no work, so then the title has to. -/
theorem volumes_by_title {e : Entry} (h : identifyById e = .pass) (all : ∀ d ∈ e.identifiers, ∃ r, resolve d = .found r ∧ r.isVolume = true) : identifyByTitle e = .pass := by
  have : (e.identifiers.map resolve).all (·.record?.any (·.isVolume)) = true := by
    refine List.all_eq_true.mpr fun l m => ?_
    obtain ⟨d, hd, rfl⟩ := List.mem_map.mp m
    obtain ⟨r, found, volume⟩ := all d hd
    simp [found, Lookup.record?, volume]
  simp only [identifyById, this, ite_true] at h
  split at h
  · cases h
  · exact h

theorem pass_has_witness {e : Entry} (h : identify e = .pass) : ∃ r, (r.agrees ∨ e.renamed r) ∧ e.has r := by
  simp only [identify] at h
  split at h; · cases h
  split at h
  · exact (byTitle_pass h).1
  · by_cases all : ∀ d ∈ e.identifiers, ∃ r, resolve d = .found r ∧ r.isVolume = true
    · exact (byTitle_pass (volumes_by_title h all)).1
    · obtain ⟨d, all⟩ := Classical.not_forall.mp all
      obtain ⟨hd, none_⟩ := Classical.not_imp.mp all
      have ⟨r, found, why⟩ := byId_pass h d hd
      rcases why with a | volume | ⟨d', hd', r', found', agrees, _⟩ | ⟨_, _, ⟨t, ht, r', has, fit, _⟩ | renamed⟩
      · exact ⟨r, .inl a, .inl ⟨d, identifiers_all hd, resolve_found found⟩⟩
      · exact absurd ⟨r, found, volume⟩ none_
      · exact ⟨r', .inl agrees, .inl ⟨d', identifiers_all hd', resolve_found found'⟩⟩
      · exact ⟨r', .inl (.inl fit), .inr ⟨t, ht, has⟩⟩
      · exact ⟨r, .inr renamed, .inl ⟨d, identifiers_all hd, resolve_found found⟩⟩

/-- Where only the title says which work it is. -/
theorem copy_needs_answers {e : Entry} (h : identify e = .pass) (volumes : ∀ d ∈ e.identifiers, ∃ r, resolve d = .found r ∧ r.isVolume = true) :
    (∃ r, e.has r ∧ ((r.fit = .matches ∧ r.isCopy = false) ∨ r.earlier = .answered true ∨ e.renamed r)) ∨ ∀ t ∈ e.judges, t.answered := by
  simp only [identify] at h
  split at h; · cases h
  split at h
  · exact (byTitle_pass h).2
  · exact (byTitle_pass (volumes_by_title h volumes)).2

/-! ### Failures -/

theorem withoutHit_fail {e : Entry} {s : Search} {why : Reason} (h : withoutHit e s = .fail why) :
    s.silence = none ∧ (e.covered ∨ ∃ r ∈ s.records, r.sameButOne = true ∧ r.fit ≠ .matches) ∧ (why = t!"not_found" ∨ ∃ r ∈ s.records, convict s.records r = .fail why) := by
  simp only [withoutHit] at h
  generalize hn : s.nearest = nearest at h
  have near {r : Record} (e : nearest = some r) : r ∈ s.records ∧ r.fit ≠ .matches := by
    have ⟨mem, fit⟩ := List.mem_filter.mp (best_mem (hn.trans e))
    exact ⟨mem, fun e => by simp [e] at fit⟩
  have names (h : (match nearest with | some r => convict s.records r | none => .fail t!"not_found") = .fail why) : why = t!"not_found" ∨ ∃ r ∈ s.records, convict s.records r = .fail why := by
    cases nearest with
    | none => exact .inl (Outcome.fail.inj h).symm
    | some r => exact .inr ⟨r, (near rfl).1, h⟩
  split at h
  · rename_i same
    split at h; · cases h
    rename_i quiet
    simp only [Option.any_eq_true] at same
    obtain ⟨r, e, same⟩ := same
    exact ⟨quiet, .inr ⟨r, (near e).1, same, (near e).2⟩, names h⟩
  · split at h; · cases h
    rename_i known
    split at h; · cases h
    rename_i quiet
    split at h; · cases h
    have known : e.indexed = true := by simpa using known
    split at h
    · rename_i sure; exact ⟨quiet, .inl ⟨known, .inl sure⟩, names h⟩
    · rename_i sure; exact ⟨quiet, .inl ⟨known, .inr sure⟩, names h⟩
    all_goals cases h

theorem byTitle_fail {e : Entry} {why : Reason} (h : identifyByTitle e = .fail why) :
    (e.covered ∨ ∃ r, r.sameButOne = true ∧ r.fit ≠ .matches ∧ e.has r) ∧ (∀ t ∈ e.judges, t.saysNo) ∧
      (why = t!"not_found" ∨ ∃ seen, (∀ r ∈ seen, e.has r) ∧ ∃ r ∈ seen, convict seen r = .fail why) := by
  unfold identifyByTitle at h
  split at h
  · obtain ⟨s, heard, closed, miss, h⟩ := inTurn_fail asked_some h
    have ⟨_, _, h⟩ := step_fail h
    have ⟨quiet, known, names⟩ := withoutHit_fail (firstVersion_fail h)
    refine ⟨known.imp_right fun ⟨r, m, same, fit⟩ => ⟨r, same, fit, all_has heard m⟩, fun t judge => ?_, names.imp_right fun found => ⟨_, fun r m => all_has heard m, found⟩⟩
    obtain ⟨p, mp, rfl⟩ := List.mem_map.mp judge
    obtain ⟨asked, needed⟩ := List.mem_filter.mp mp
    refine searchOne_no ((heard.quiet (withHalves_keeps.1 quiet)).2 p asked needed) ((heard.closed closed).2 p asked) (List.eq_nil_iff_forall_not_mem.mpr fun r m => ?_)
    have ⟨m, fit⟩ := hits_mem m
    have : r ∈ hits s.records := List.mem_filter.mpr ⟨(heard.records r).mpr (.inr ⟨p, asked, m⟩), by simp [fit]⟩
    rw [miss] at this; cases this
  · cases h

theorem not_volume {r : Record} (h : (!r.isVolume) = true) : r.isVolume = false := by simpa using h

theorem byId_fail {e : Entry} {why : Reason} (h : identifyById e = .fail why) :
    (∃ d ∈ e.identifiers, d.missing ∧ ∀ r ∈ e.titles.records, d.id ∉ r.ids) ∨
    (∃ d ∈ e.identifiers, ∃ r, resolve d = .found r ∧ r.fit ≠ .matches ∧ r.isVolume = false ∧ r.earlier ≠ .answered true ∧ (e.another r ∨ ∀ t ∈ e.witnesses, t.saysNo)) ∨
    ((∀ d ∈ e.identifiers, ∃ r, resolve d = .found r ∧ r.isVolume = true) ∧ identifyByTitle e = .fail why) := by
  simp only [identifyById] at h
  split at h; · cases h
  split at h
  · rename_i volumes
    exact .inr (.inr ⟨fun d hd => volume_found (List.all_eq_true.mp volumes _ (List.mem_map_of_mem hd)), h⟩)
  split at h; · cases h
  rename_i closed
  split at h
  · rename_i absent
    split at h; · cases h
    rename_i unknown
    obtain ⟨l, m, a⟩ := List.any_eq_true.mp absent
    obtain ⟨d, hd, rfl⟩ := List.mem_map.mp m
    refine .inl ⟨d, hd, resolve_absent (by cases x : resolve d <;> simp_all [Lookup.isAbsent]), fun r mr listed => unknown ?_⟩
    exact List.any_eq_true.mpr ⟨r, List.mem_append_right _ mr, List.any_eq_true.mpr ⟨d, hd, by simp [a, listed]⟩⟩
  rcases List.mem_append.mp (worst_fail h) with m | m
  · obtain ⟨w, mw, verdict⟩ := List.mem_map.mp m
    obtain ⟨mo, bad⟩ := List.mem_filter.mp mw
    have bad' : w.fit ≠ .matches := by simp only [Bool.and_eq_true, decide_eq_true_eq] at bad; exact bad.1
    obtain ⟨l, ml, el⟩ := List.mem_filterMap.mp ((List.mem_append.mp mo).resolve_left fun m => bad' (hits_mem m).2)
    obtain ⟨r, mr, rfl⟩ := List.mem_map.mp ml
    obtain ⟨mr, disagrees⟩ := List.mem_filter.mp mr
    obtain ⟨mr, single⟩ := List.mem_filter.mp mr
    obtain ⟨l, ml, el'⟩ := List.mem_filterMap.mp mr
    obtain ⟨d, hd, rfl⟩ := List.mem_map.mp ml
    have found := record_found el'
    have via := record_found el
    have late : r.earlier ≠ .answered true := fun early => by
      simp only [viaEarlier, early, ite_true, Lookup.found.injEq] at via
      subst via; simp at bad
    have same : r = w := (viaEarlier_found via).resolve_right fun ⟨early, _⟩ => late early
    subst same
    refine .inr (.inl ⟨d, hd, r, found, bad', not_volume single, late, ?_⟩)
    have asked : e.titles.open_ = false := by
      simp only [Bool.or_eq_true, Bool.and_eq_true, not_or, not_and, Bool.not_eq_true, Bool.not_eq_true'] at closed
      exact closed.1.2 (.inr (List.isEmpty_eq_false_iff.mpr (List.ne_nil_of_mem mw)))
    -- a record of the claimed title that is not linked to this one
    have own {r' : Record} (m' : r' ∈ hits e.titles.records) (apart : linked r' r = false) : e.another r :=
      have ⟨m', fit⟩ := hits_mem m'
      have ⟨t, ht, has⟩ := searchTitle_has m'
      .inr ⟨t, witnesses_everybody ht, r', has, fit, apart⟩
    simp only [judge] at verdict
    split at verdict
    · rename_i sib
      simp only [sibling, Bool.and_eq_true, Bool.not_eq_true', List.isEmpty_eq_false_iff] at sib
      obtain ⟨r', m'⟩ := List.exists_mem_of_ne_nil _ sib.1.1
      have := List.all_eq_true.mp sib.2 r' m'
      simp only [Bool.and_eq_true, Bool.not_eq_true'] at this
      exact .inl (own m' this.1)
    split at verdict
    · split at verdict; · cases verdict
      split at verdict
      · rename_i first; subst verdict; exact absurd first underFirstTitle_not_fail
      split at verdict; · cases verdict
      rename_i quiet
      split at verdict; · cases verdict
      rename_i miss
      simp only [Bool.or_eq_true, not_or] at miss
      have miss := miss.1
      refine .inr ?_
      cases title : e.hasTitle with
      | false => simp [Entry.titles, searchTitle, title] at quiet
      | true =>
        simp only [Entry.titles, searchTitle, title, ite_true] at quiet asked miss
        exact search_no quiet asked (by simpa using miss)
    · rename_i kind
      split at verdict; · cases verdict
      rename_i apart
      have kind : r.fit = .other := by simpa using kind
      cases p : r.samePeople
      · exact .inl (.inl ⟨kind, .inl p⟩)
      cases y : r.yearFar
      · cases a : e.hasAuthors
        · exact .inl (.inl ⟨kind, .inr (.inr a)⟩)
        · simp only [p, y, a, Bool.not_false, Bool.true_and, Bool.or_eq_true, not_or, Bool.not_eq_true', Bool.not_eq_false, List.any_eq_true] at apart
          obtain ⟨_, r', m', l⟩ := apart
          exact .inl (own m' (by simpa using l))
      · exact .inl (.inl ⟨kind, .inr (.inl y)⟩)
  · obtain ⟨why', _, e⟩ := List.mem_map.mp m; cases e

theorem fail_has_evidence {e : Entry} {why : Reason} (h : identify e = .fail why) :
    (∃ d ∈ e.identifiers, d.missing ∧ ∀ r ∈ e.titles.records, d.id ∉ r.ids) ∨
    (∃ d ∈ e.identifiers, ∃ r, resolve d = .found r ∧ r.fit ≠ .matches ∧ r.isVolume = false ∧ r.earlier ≠ .answered true ∧ (e.another r ∨ ∀ t ∈ e.witnesses, t.saysNo)) ∨
    ((∀ d ∈ e.identifiers, ∃ r, resolve d = .found r ∧ r.isVolume = true) ∧ (e.covered ∨ ∃ r, r.sameButOne = true ∧ r.fit ≠ .matches ∧ e.has r) ∧ ∀ t ∈ e.judges, t.saysNo) := by
  simp only [identify] at h
  split at h; · cases h
  split at h
  · rename_i none_
    have ⟨known, no, _⟩ := byTitle_fail h
    exact .inr (.inr ⟨fun d hd => (by rw [List.isEmpty_iff.mp none_] at hd; cases hd), known, no⟩)
  · rcases byId_fail h with a | b | ⟨volumes, h⟩
    · exact .inl a
    · exact .inr (.inl b)
    · have ⟨known, no, _⟩ := byTitle_fail h
      exact .inr (.inr ⟨volumes, known, no⟩)

/-! ### The order of the authors -/

theorem judge_fail {hasAuthors : Bool} {found arxiv : Search} {known : List Record} {wrong : Record} {why : Reason} (h : judge hasAuthors found arxiv known wrong = .fail why) :
    why = t!"identifier_conflict" ∨ convict (known ++ found.records) wrong = .fail why := by
  simp only [judge] at h
  split at h; · exact .inl (Outcome.fail.inj h).symm
  split at h
  · split at h; · cases h
    split at h
    · rename_i first; subst h; exact absurd first underFirstTitle_not_fail
    split at h; · cases h
    split at h; · cases h
    exact .inr h
  · split at h; · cases h
    exact .inl (Outcome.fail.inj h).symm

/-- What counts of an identifier's record is what the registry sent, also where an earlier version decides whether it fits. -/
theorem known_has {e : Entry} {x : Record} {matched : Record → Bool} (h : x ∈ (((((e.identifiers.map resolve).filterMap (·.record?)).filter (!·.isVolume)).filter matched).map viaEarlier).filterMap (·.record?)) :
    ∃ r, e.has r ∧ r.registry = x.registry ∧ r.reordered = x.reordered ∧ r.authors = x.authors ∧ r.ids = x.ids ∧ (x.fit ≠ .matches → x = r) := by
  obtain ⟨_, later, found⟩ := List.mem_filterMap.mp h
  obtain ⟨r, m, rfl⟩ := List.mem_map.mp later
  obtain ⟨_, m', found'⟩ := List.mem_filterMap.mp (List.mem_filter.mp (List.mem_filter.mp m).1).1
  obtain ⟨d, hd, rfl⟩ := List.mem_map.mp m'
  refine ⟨r, .inl ⟨d, identifiers_all hd, resolve_found (record_found found')⟩, ?_⟩
  have found := record_found found
  simp only [viaEarlier] at found
  split at found
  · cases found; exact ⟨rfl, rfl, rfl, rfl, fun _ => rfl⟩
  · cases found
  · cases found
  · rename_i fits _
    cases fits <;> simp only [Lookup.found.injEq, ite_true, Bool.false_eq_true, ite_false] at found <;> subst found
    · exact ⟨rfl, rfl, rfl, rfl, fun _ => rfl⟩
    · exact ⟨rfl, rfl, rfl, rfl, fun other => absurd rfl other⟩

theorem order_takes_two {e : Entry} (h : identify e = .fail t!"author_mismatch") : (∃ r, e.has r ∧ r.fit = .authors ∧ r.reordered = false) ∨ e.orderAgreed := by
  have authors {f : Fit} (h : t!"author_mismatch" = reasonOf f) : f = .authors := by cases f <;> first | rfl | exact absurd h (by decide)
  have convicted {seen : List Record} {r : Record} (all : ∀ x ∈ seen, ∃ r, e.has r ∧ r.registry = x.registry ∧ r.reordered = x.reordered ∧ r.authors = x.authors ∧ r.ids = x.ids) (has : e.has r)
      (h : convict seen r = .fail t!"author_mismatch") : (∃ r, e.has r ∧ r.fit = .authors ∧ r.reordered = false) ∨ e.orderAgreed := by
    have ⟨why, order⟩ := convict_fail h
    refine order.imp (fun same => ⟨r, has, authors why, same⟩) fun two => ?_
    simp only [orderAgreed, Bool.and_eq_true, List.any_eq_true, decide_eq_true_eq, Bool.not_eq_true'] at two
    obtain ⟨a, ma, ⟨ra, da⟩, b, mb, ⟨⟨rb, db⟩, own⟩, same⟩ := two
    obtain ⟨a', ha, a1, a2, a3, _⟩ := all a ma
    obtain ⟨b', hb, b1, b2, b3, b4⟩ := all b mb
    exact ⟨a', ha, a2.trans ra, a1.trans da, b', hb, b2.trans rb, fun e => db (b1.symm.trans e), by simpa only [Record.onArxiv, b4] using own, a3.trans (same.trans b3.symm)⟩
  have title (h : identifyByTitle e = .fail t!"author_mismatch") : (∃ r, e.has r ∧ r.fit = .authors ∧ r.reordered = false) ∨ e.orderAgreed := by
    obtain ⟨_, _, none_ | ⟨seen, all, r, m, h⟩⟩ := byTitle_fail h
    · exact absurd none_ (by decide)
    · exact convicted (fun x mx => ⟨x, all x mx, rfl, rfl, rfl, rfl⟩) (all r m) h
  simp only [identify] at h
  split at h; · cases h
  split at h; · exact title h
  simp only [identifyById] at h
  split at h; · cases h
  split at h; · exact title h
  split at h; · cases h
  split at h
  · split at h; · cases h
    exact absurd (Outcome.fail.inj h) (by decide)
  rcases List.mem_append.mp (worst_fail h) with m | m
  · obtain ⟨w, mw, verdict⟩ := List.mem_map.mp m
    obtain ⟨mw, other⟩ := List.mem_filter.mp mw
    have other : w.fit ≠ .matches := by simp only [Bool.and_eq_true, decide_eq_true_eq] at other; exact other.1
    rcases judge_fail verdict with e | h
    · exact absurd e (by decide)
    obtain ⟨r, has, _, _, _, _, same⟩ := known_has ((List.mem_append.mp mw).resolve_left fun m => other (hits_mem m).2)
    refine convicted (fun x mx => ?_) (by rw [same other]; exact has) h
    rcases List.mem_append.mp mx with mx | mx
    · rcases List.mem_append.mp mx with mx | mx
      · obtain ⟨_, m, found⟩ := List.mem_filterMap.mp (List.mem_filter.mp (hits_mem mx).1).1
        obtain ⟨d, hd, rfl⟩ := List.mem_map.mp m
        exact ⟨x, .inl ⟨d, identifiers_all hd, resolve_found (record_found found)⟩, rfl, rfl, rfl, rfl⟩
      · obtain ⟨r, has, a, b, c, d, _⟩ := known_has mx; exact ⟨r, has, a, b, c, d⟩
    · obtain ⟨t, ht, has⟩ := searchTitle_has mx
      exact ⟨x, .inr ⟨t, witnesses_everybody ht, has⟩, rfl, rfl, rfl, rfl⟩
  · obtain ⟨_, _, e⟩ := List.mem_map.mp m; cases e

/-! ### "There is no such work" -/

theorem reasonOf_not_found (f : Fit) : reasonOf f ≠ t!"not_found" := by cases f <;> decide

theorem convict_not_found {seen : List Record} {r : Record} : convict seen r ≠ .fail t!"not_found" := fun h => reasonOf_not_found _ (convict_fail h).1.symm

theorem withoutHit_not_found {e : Entry} {s : Search} (h : withoutHit e s = .fail t!"not_found") (miss : hits s.records = []) :
    e.covered ∧ s.silence = none ∧ ∀ r ∈ s.records, r.fit = .other := by
  simp only [withoutHit] at h
  -- this is what is said if no record is near
  have far {o : Option Record} (h : (match o with | some r => convict s.records r | none => .fail t!"not_found") = .fail t!"not_found") : o = none := by
    cases o with
    | none => rfl
    | some r => exact absurd h convict_not_found
  split at h
  · rename_i same
    split at h; · cases h
    rw [far h] at same; cases same
  split at h; · cases h
  rename_i known
  split at h; · cases h
  rename_i quiet
  split at h; · cases h
  rename_i sure
  have ⟨journal, nobody⟩ : (e.doubt = none ∨ e.doubt = some (.answered true)) ∧ (match s.nearest with | some r => convict s.records r | none => .fail t!"not_found") = .fail t!"not_found" := by
    split at h
    · rename_i d; exact ⟨.inl d, h⟩
    · rename_i d; exact ⟨.inr d, h⟩
    all_goals cases h
  have doubtful := best_none (far nobody)
  refine ⟨⟨by simpa using known, journal⟩, quiet, fun r m => ?_⟩
  have never {p : Record → Bool} (none_ : s.records.filter p = []) (yes : p r = true) : False := by
    have := List.mem_filter.mpr ⟨m, yes⟩; rw [none_] at this; cases this
  cases f : r.fit with
  | other => rfl
  | «matches» => exact (never miss (by simp [f])).elim
  | unconfirmed => exact absurd (List.any_eq_true.mpr ⟨r, m, by simp [f]⟩) sure
  | _ => exact (never doubtful (by simp [f])).elim

theorem judge_not_found {hasAuthors : Bool} {found arxiv : Search} {known : List Record} {wrong : Record} : judge hasAuthors found arxiv known wrong ≠ .fail t!"not_found" := fun h =>
  (judge_fail h).elim (by decide) convict_not_found

/-- Only a search by title ends like this. -/
theorem not_found_by_title {e : Entry} (h : identify e = .fail t!"not_found") : identifyByTitle e = .fail t!"not_found" := by
  simp only [identify] at h
  split at h; · cases h
  split at h; · exact h
  simp only [identifyById] at h
  split at h; · cases h
  split at h; · exact h
  split at h; · cases h
  split at h
  · split at h; · cases h
    exact absurd (Outcome.fail.inj h) (by decide)
  rcases List.mem_append.mp (worst_fail h) with m | m
  · obtain ⟨_, _, verdict⟩ := List.mem_map.mp m; exact absurd verdict judge_not_found
  · obtain ⟨_, _, e⟩ := List.mem_map.mp m; cases e

theorem not_found_was_looked_for {e : Entry} (h : identify e = .fail t!"not_found") : e.covered ∧
    ∀ t ∈ e.judges, (∃ a, (t.first = some a ∨ t.second = some a) ∧ a.nothingLike) ∧ ∀ half ∈ t.halves, ∃ a, half = some a ∧ a.nothingLike := by
  have h := not_found_by_title h
  unfold identifyByTitle at h
  split at h
  · obtain ⟨s, heard, closed, miss, h⟩ := inTurn_fail asked_some h
    have ⟨closed', miss', h⟩ := step_fail h
    have ⟨indexed, quiet, other⟩ := withoutHit_not_found (firstVersion_fail h) (miss' rfl)
    have fits : ∀ r ∈ s.records, r.fit ≠ .other := fun r m => by
      rcases (heard.records r).mp m with m | ⟨p, _, m⟩
      · cases m
      · exact searchOne_fits m
    have nothing' : (withHalves s e.asked).records = [] := List.eq_nil_iff_forall_not_mem.mpr fun r m => withHalves_fits fits r m (other r m)
    have nothing := withHalves_keeps.2.2 nothing'
    have all {a : Answer} (none_ : fitting a = []) : ∀ r ∈ a.records, r.fit = .other := fun r m => Classical.byContradiction fun fit => by
      have : r ∈ fitting a := List.mem_filter.mpr ⟨m, by simpa using fit⟩
      rw [none_] at this; cases this
    refine ⟨indexed, fun t judge => ?_⟩
    obtain ⟨p, mp, rfl⟩ := List.mem_map.mp judge
    obtain ⟨asked, needed⟩ := List.mem_filter.mp mp
    refine ⟨?_, fun half m => ?_⟩
    · have none_ : (searchOne p.2).records = [] := List.eq_nil_iff_forall_not_mem.mpr fun r m => by
        have := (heard.records r).mpr (.inr ⟨p, asked, m⟩); rw [nothing] at this; cases this
      have ⟨a, said, full, heard'⟩ := searchOne_full ((heard.quiet (withHalves_keeps.1 quiet)).2 p asked needed) ((heard.closed closed).2 p asked) (by simp [none_, hits])
      exact ⟨a, said, full, all (List.eq_nil_iff_forall_not_mem.mpr fun r m => by have := heard' r m; rw [none_] at this; cases this)⟩
    · have ⟨a, said, full, none_⟩ := withHalves_nothing quiet closed' nothing' p asked needed half m
      exact ⟨a, said, full, all none_⟩
  · cases h

/-! ### Outages -/

theorem outage_is_inconclusive {e : Entry} (h : e.outage) : ∃ why, identify e = .inconclusive why := by
  cases v : identify e with
  | inconclusive why => exact ⟨why, rfl⟩
  | pass =>
    have ⟨r, _, has⟩ := pass_has_witness v
    exfalso
    rcases has with ⟨d, hd, has⟩ | ⟨t, ht, a, asked, m⟩
    · have ⟨_, a, b, c, d, s⟩ := h.1 d hd
      rcases has with e | e | e | e | e
      · simp_all [Lookup.quiet]
      · simp_all [Lookup.quiet]
      · simp_all [Lookup.quiet]
      · simp_all [Lookup.quiet]
      · simp [e, Successor.quiet, Lookup.quiet] at s
    · have ⟨a, b, c⟩ := h.2 t ht
      rcases asked with e | e | e
      · simp_all [quietAnswer]
      · simp_all [quietAnswer]
      · have := c _ e; simp_all [quietAnswer]
  | fail why =>
    exfalso
    rcases fail_has_evidence v with ⟨d, hd, m, _⟩ | ⟨d, hd, r, found, _⟩ | ⟨_, _, all⟩
    · have ⟨a, _, _, _, b, s⟩ := h.1 d (identifiers_all hd)
      rcases m with ⟨_, m | m⟩ | ⟨_, m⟩
      · cases x : d.agency <;> simp_all [Agency.quiet]
      · cases x : d.successor with
        | moved to => cases to <;> simp_all [Successor.quiet, Lookup.quiet]
        | _ => simp [x] at m
      · cases x : d.history <;> simp_all [Lookup.quiet]
    · have ⟨_, a, b, c, d, s⟩ := h.1 d (identifiers_all hd)
      rcases resolve_found found with e | e | e | e | e
      · simp_all [Lookup.quiet]
      · simp_all [Lookup.quiet]
      · simp_all [Lookup.quiet]
      · simp_all [Lookup.quiet]
      · simp [e, Successor.quiet, Lookup.quiet] at s
    · have ⟨a, b, _⟩ := h.2 e.dblp (by simp [Entry.everybody, Entry.asked])
      obtain ⟨x, asked, ⟨s, _⟩, _⟩ := all e.dblp (by simp [Entry.judges, Entry.asked])
      rcases asked with e | e <;> simp_all [quietAnswer]

/-! ## D-RETRACT -/

/-- A retraction in force, in the notices that the agency of the cited form holds, fails the work. -/
theorem known_retraction_fails {a : RetractionAnswers} {c : Form} (cited : a.cited = some c) (asked : a.unfinished = false)
    {n : Notice} (hn : n ∈ standing c.own.list) (over : ends n = true) : ∃ why, deriveRetraction a = .fail why := by
  simp only [deriveRetraction, cited, asked, Bool.false_eq_true, ite_false]
  cases f : (standing c.own.list).find? ends with
  | some m => exact ⟨_, rfl⟩
  | none => exact absurd over (by simpa using List.find?_eq_none.mp f n hn)

theorem retraction_fail_has_notice {a : RetractionAnswers} {why : Reason} (h : deriveRetraction a = .fail why) :
    ∃ c, a.cited = some c ∧ ∃ n ∈ standing c.own.list, ends n = true := by
  simp only [deriveRetraction] at h
  split at h; · cases h
  split at h
  · rename_i c cited
    split at h
    · rename_i n f; exact ⟨c, cited, n, List.mem_of_find?_eq_some f, List.find?_some f⟩
    · repeat' split at h
      all_goals cases h
  · repeat' split at h
    all_goals cases h

theorem reversal_has_notice {a : RetractionAnswers} (h : reversal a = true) : deriveRetraction a = .pass ∧ ∃ c, a.cited = some c ∧ ∃ n ∈ c.own.list, n.effect = .reinstated := by
  simp only [reversal, Bool.and_eq_true, decide_eq_true_eq, Option.any_eq_true, List.any_eq_true] at h
  exact h

/-- "Clean" takes the word of everybody who is needed. -/
theorem clean_needs_answers {a : RetractionAnswers} (h : deriveRetraction a = .pass) : (∀ n ∈ a.needed, n.answered) ∧
    ((∃ c, a.cited = some c ∧ (∀ n ∈ standing c.own.list, ends n = false) ∧ (c.merged = false → ∀ n ∈ c.openalex.list, ends n = false)) ∨
    (a.cited = none ∧ (∃ notices, a.known notices ∧ ∀ n ∈ notices, ends n = false) ∧
      ((∀ o ∈ a.others, o.openalex.found? = none) → a.byKey = none → ∀ t, a.title = some t → t.answered))) := by
  simp only [deriveRetraction] at h
  split at h; · cases h
  rename_i closed
  simp only [RetractionAnswers.unfinished, Bool.or_eq_true, not_or, Bool.not_eq_true, List.any_append] at closed
  have answered (quiet : a.needed.findSome? (·.silence?) = none) : ∀ n ∈ a.needed, n.answered := by
    intro n m
    refine ⟨?_, List.findSome?_eq_none_iff.mp quiet n m⟩
    simp only [RetractionAnswers.needed, List.mem_append] at m
    rcases m with m | m
    · simpa using List.any_eq_false.mp closed.1.1 n m
    · split at m
      · simpa using List.any_eq_false.mp closed.1.2 n m
      · cases m
  split at h
  · rename_i c cited
    split at h; · cases h
    rename_i none_
    split at h; · cases h
    rename_i quiet
    split at h; · cases h
    rename_i undoubted
    refine ⟨answered quiet, .inl ⟨c, cited, fun n hn => by simpa using List.find?_eq_none.mp none_ n hn, fun alone n hn => ?_⟩⟩
    simp only [alone, Bool.not_false, Bool.true_and, Bool.not_eq_true] at undoubted
    simpa using List.any_eq_false.mp undoubted n hn
  · rename_i none_
    split at h; · cases h
    rename_i quiet
    split at h; · cases h
    rename_i notices known
    split at h; · cases h
    rename_i undoubted
    have clean : ∀ n ∈ notices, ends n = false := fun n hn => by simpa using List.any_eq_false.mp (by simpa using undoubted) n hn
    refine ⟨answered (Option.or_eq_none_iff.mp quiet).1, .inr ⟨none_, ⟨notices, known, clean⟩, fun noForm noKey t title => ?_⟩⟩
    have quiet := (Option.or_eq_none_iff.mp quiet).2
    have open_ : a.records.1.open_ = false := by simpa [none_] using closed.2
    simp only [RetractionAnswers.records, List.filterMap_eq_nil_iff.mpr noForm, noKey, title] at quiet open_ known
    split at known; · cases known
    rename_i some_
    have none_ : (((search [t]).records.filter (·.isWork)).flatMap (·.notices)).any ends = false := by
      simp only [Option.some.injEq] at known
      exact List.any_eq_false.mpr fun n hn => by simpa using clean n (known ▸ hn)
    simp only [some_, Bool.false_eq_true, ite_false, none_] at quiet open_
    exact searchOne_answered (by simpa [search, together] using quiet) (by simpa [search, together] using open_)

theorem search_quiet {t : TitleAnswers} (h : t.quiet) : (search [t]).records = [] := by
  refine List.eq_nil_iff_forall_not_mem.mpr fun r m => ?_
  have ⟨t', ht, a, asked, mem⟩ := search_has m
  cases List.mem_singleton.mp ht
  rcases asked with e | e | e
  · have := h.1; simp_all [quietAnswer]
  · have := h.2.1; simp_all [quietAnswer]
  · have := h.2.2 _ e; simp_all [quietAnswer]

theorem retraction_outage {a : RetractionAnswers} (h : a.outage) : ∃ why, deriveRetraction a = .inconclusive why := by
  cases v : deriveRetraction a with
  | inconclusive why => exact ⟨why, rfl⟩
  | fail why =>
    obtain ⟨c, cited, n, hn, _⟩ := retraction_fail_has_notice v
    simp only [RetractionAnswers.outage, cited] at h
    cases x : c.own <;> simp_all [Notices.quiet, Notices.list, Notices.found?, standing, reinstated]
  | pass =>
    have ⟨answered, clean⟩ := clean_needs_answers v
    rcases clean with ⟨c, cited, _⟩ | ⟨none_, ⟨notices, known, _⟩, _⟩
    · simp only [RetractionAnswers.outage, cited] at h
      have := answered c.own (by simp [RetractionAnswers.needed, RetractionAnswers.asked, cited])
      cases x : c.own <;> simp_all [Notices.quiet, Notices.answered, Notices.isOpen, Notices.silence?]
    · simp only [RetractionAnswers.outage, none_] at h
      have nothing : a.others.filterMap (·.openalex.found?) = [] :=
        List.filterMap_eq_nil_iff.mpr fun o ho => by have := h.1 o ho; cases x : o.openalex <;> simp_all [Notices.quiet, Notices.found?]
      simp only [RetractionAnswers.known, RetractionAnswers.records, nothing] at known
      split at known
      · rename_i n key
        have := h.2.1 n key
        cases x : n <;> simp_all [Notices.quiet, Notices.found?]
      · cases known
      · rename_i t _ asked
        simp [search_quiet (h.2.2 t asked)] at known

end Keraia.Registry

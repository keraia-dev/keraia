-- SPDX-License-Identifier: AGPL-3.0-only
import Keraia.Model.History
import Keraia.Proof.Lookup

namespace Keraia.History

theorem admits_narrow {l : Limit} {m n : Nat} : (l.narrow m).admits n = true ↔ l.admits n = true ∧ n ≤ m := by
  cases l <;> simp [Limit.narrow, Limit.admits] <;> omega

theorem lookup_without {sessions : Sessions} {id x : Text} (h : x ≠ id) : (without id sessions).lookup x = sessions.lookup x := by
  unfold without
  induction sessions with
  | nil => rfl
  | cons entry rest ih =>
    obtain ⟨k, p⟩ := entry
    by_cases e : k = id
    · simp only [ne_eq, decide_not] at ih
      simp [e, List.lookup_cons, ih, show (x == id) = false by simpa using h]
    · simp only [ne_eq, decide_not] at ih
      simp [e, List.lookup_cons, ih]

/-- A derivation of `Sees` for an event with a session, by its length. -/
inductive Path (sessions : Sessions) (n : Nat) (s : Text) : Nat → Text → Prop
  | here : Path sessions n s 0 s
  | up {k viewer p} : sessions.lookup viewer = some (some p) → n ≤ p.seq → Path sessions n s k p.session → Path sessions n s (k + 1) viewer

theorem path_of_sees {sessions : Sessions} {viewer : Text} {place : Place} (h : Sees sessions viewer place) :
    ∀ s, place.session = some s → ∃ k, Path sessions place.seq s k viewer := by
  induction h with
  | shared => intro s e; cases e
  | own => intro s e; cases e; exact ⟨0, .here⟩
  | inherited look below _ ih => intro s e; have ⟨k, p⟩ := ih s e; exact ⟨k + 1, .up look below p⟩

theorem lineage_sound (sessions : Sessions) : ∀ (size : Nat) (rest : Sessions) (seen : List Text) (id : Text) (limit : Limit), rest.length ≤ size →
    (∀ x y, x ∉ seen → rest.lookup x = some y → sessions.lookup x = some y) →
    ∀ s l, (s, l) ∈ lineage rest seen id limit → ∀ n, l.admits n = true → limit.admits n = true ∧ Sees sessions id ⟨n, some s⟩ := by
  intro size
  induction size with
  | zero =>
    intro rest seen id limit small agree s l mem n ok
    have : rest = [] := List.length_eq_zero_iff.mp (by omega)
    subst this
    unfold lineage at mem
    split at mem; · simp at mem
    simp at mem
    obtain ⟨rfl, rfl⟩ := mem
    exact ⟨ok, .own⟩
  | succ size ih =>
    intro rest seen id limit small agree s l mem n ok
    unfold lineage at mem
    split at mem; · simp at mem
    rename_i new
    rcases List.mem_cons.mp mem with e | mem
    · cases e; exact ⟨ok, .own⟩
    · split at mem
      · rename_i p look
        have shorter := rest_shorter look
        have ⟨a, b⟩ := ih _ _ _ _ (by omega) (fun x y out found => by
          simp only [List.mem_cons, not_or] at out
          rw [lookup_without out.1] at found
          exact agree x y out.2 found) s l mem n ok
        have ⟨c, d⟩ := admits_narrow.mp a
        exact ⟨c, .inherited (agree id _ new look) d b⟩
      · simp at mem

/-- Every event on a shortest path is found, whatever was visited before, as long as no visited session sees it on a shorter way. -/
theorem lineage_complete (sessions : Sessions) (n : Nat) (s : Text) : ∀ (k : Nat) (rest : Sessions) (seen : List Text) (id : Text) (limit : Limit),
    (∀ x, x ∉ seen → rest.lookup x = sessions.lookup x) → id ∉ seen → limit.admits n = true → Path sessions n s k id → (∀ j < k, ¬ Path sessions n s j id) →
    (∀ x ∈ seen, ∀ j ≤ k, ¬ Path sessions n s j x) → ((lineage rest seen id limit).lookup s).any (·.admits n) = true := by
  intro k
  induction k with
  | zero =>
    intro rest seen id limit _ new ok path _ _
    cases path
    unfold lineage
    simp [new, ok]
  | succ k ih =>
    intro rest seen id limit agree new ok path shortest others
    have away : (s == id) = false := by
      simp only [beq_eq_false_iff_ne, ne_eq]
      intro e; subst e; exact shortest 0 (by omega) .here
    cases path with
    | up look below path =>
      rename_i p
      unfold lineage
      simp only [new, ite_false, List.lookup_cons, away]
      split
      · rename_i q found
        rw [agree id new, look] at found
        cases found
        refine ih _ _ _ _ (fun x out => ?_) ?_ (admits_narrow.mpr ⟨ok, below⟩) path ?_ ?_
        · simp only [List.mem_cons, not_or] at out; rw [lookup_without out.1, agree x out.2]
        · intro mem
          rcases List.mem_cons.mp mem with e | mem
          · rw [e] at path; exact shortest k (by omega) path
          · exact others _ mem k (by omega) path
        · intro j less shorter; exact shortest (j + 1) (by omega) (.up look below shorter)
        · intro x mem j le path
          rcases List.mem_cons.mp mem with e | mem
          · rw [e] at path; exact shortest j (by omega) path
          · exact others x mem j (by omega) path
      · rename_i none_; exact absurd (agree id new ▸ look) (none_ p)

theorem exists_least {P : Nat → Prop} {k : Nat} (h : P k) : ∃ m, P m ∧ ∀ j < m, ¬ P j := by
  induction k using Nat.strongRecOn with
  | ind k ih =>
    by_cases e : ∃ j < k, P j
    · have ⟨j, less, p⟩ := e; exact ih j less p
    · exact ⟨k, h, fun j less p => e ⟨j, less, p⟩⟩

/-- The loop decides the rule, also for ledgers whose sessions form a ring. -/
theorem sees_iff {sessions : Sessions} {viewer : Text} {place : Place} : sees sessions viewer place = true ↔ Sees sessions viewer place := by
  obtain ⟨n, session⟩ := place
  cases session with
  | none => exact ⟨fun _ => .shared, fun _ => rfl⟩
  | some s =>
    constructor
    · intro h
      simp only [sees, has] at h
      cases e : (lineage sessions [] viewer none).lookup s with
      | none => simp [e] at h
      | some l =>
        simp only [e, Option.map_some, Option.getD_some] at h
        exact (lineage_sound sessions _ sessions [] viewer none (Nat.le_refl _) (fun _ _ _ h => h) s l (mem_of_lookup e) n h).2
    · intro h
      have ⟨_, path⟩ := path_of_sees h s rfl
      have ⟨m, path, least⟩ := exists_least (P := fun k => Path sessions n s k viewer) path
      have := lineage_complete sessions n s m sessions [] viewer none (fun _ _ => rfl) (by simp) rfl path least (by simp)
      simp only [sees, has]
      cases e : (lineage sessions [] viewer none).lookup s <;> simp_all

end Keraia.History

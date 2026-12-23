-- SPDX-License-Identifier: AGPL-3.0-only
import Keraia.Model.Text

/-!
Which events belong to the history of a session: the rule of `packages/schema/EVENTS.md`, "Sessions
and branches", and the loop in `DocumentView` (`packages/kernel/src/document/view.ts`) that decides it.
-/

namespace Keraia.History

/-- Where an event stands. Events of nobody's session have none. -/
structure Place where
  seq : Nat
  session : Option Text

/-- The session that another one continues or branches from, and the last event it takes from there. -/
structure Parent where
  session : Text
  seq : Nat

abbrev Sessions := List (Text × Option Parent)

/-- The rule: a history holds its own events, those of the parent's history up to the parent position, and the events without a session. -/
inductive Sees (sessions : Sessions) : Text → Place → Prop
  | shared {viewer n} : Sees sessions viewer ⟨n, none⟩
  | own {viewer n} : Sees sessions viewer ⟨n, some viewer⟩
  | inherited {viewer p place} : sessions.lookup viewer = some (some p) → place.seq ≤ p.seq → Sees sessions p.session place → Sees sessions viewer place

/-! ## The loop -/

/-- A limit on positions; `none` is no limit. -/
abbrev Limit := Option Nat
def Limit.admits (l : Limit) (seq : Nat) : Bool := l.all (seq ≤ ·)
def Limit.narrow (l : Limit) (seq : Nat) : Limit := some ((l.map (min · seq)).getD seq)

def without (id : Text) (sessions : Sessions) : Sessions := sessions.filter (·.1 ≠ id)

theorem rest_shorter {sessions : Sessions} {id : Text} {x : Option Parent} (h : sessions.lookup id = some x) :
    (without id sessions).length < sessions.length := by
  unfold without
  induction sessions with
  | nil => simp at h
  | cons entry rest ih =>
    obtain ⟨k, p⟩ := entry
    rw [List.lookup_cons] at h
    split at h
    · rename_i e
      have : k = id := (beq_iff_eq.mp e).symm
      simp only [List.filter_cons, this, ne_eq, not_true_eq_false, decide_false, Bool.false_eq_true, ite_false, List.length_cons]
      exact Nat.lt_succ_of_le (List.length_filter_le _ _)
    · have := ih h
      simp only [List.filter_cons]
      split <;> simp only [List.length_cons] <;> omega

/-- The session and its ancestors, each with the last of its events that counts. `rest` holds the sessions not yet visited, so a ring of parents ends. -/
def lineage (rest : Sessions) (seen : List Text) (id : Text) (limit : Limit) : List (Text × Limit) :=
  if id ∈ seen then [] else
  (id, limit) :: match _h : rest.lookup id with
    | some (some p) => lineage (without id rest) (id :: seen) p.session (limit.narrow p.seq)
    | _ => []
termination_by rest.length
decreasing_by exact rest_shorter _h

/-- `DocumentView.has` -/
def has (line : List (Text × Limit)) (place : Place) : Bool :=
  match place.session with
  | none => true
  | some s => ((line.lookup s).map (·.admits place.seq)).getD false

def sees (sessions : Sessions) (viewer : Text) (place : Place) : Bool := has (lineage sessions [] viewer none) place

end Keraia.History

-- SPDX-License-Identifier: AGPL-3.0-only

namespace Keraia

theorem mem_of_lookup {α β : Type} [BEq α] [LawfulBEq α] {rows : List (α × β)} {key : α} {x : β} (h : rows.lookup key = some x) : (key, x) ∈ rows := by
  obtain ⟨_, _, rfl, _⟩ := List.lookup_eq_some_iff.mp h
  simp

end Keraia

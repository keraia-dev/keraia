-- SPDX-License-Identifier: AGPL-3.0-only
namespace Keraia
-- Lean writes a function for every such type, with faster code beside it: that is no reason to refuse.
inductive Colour | red | green (shade : Nat)
theorem Theorems.honest (a b : Nat) : a + b = b + a := Nat.add_comm a b
theorem Theorems.classical (p : Prop) : p ∨ ¬p := Classical.em p
end Keraia

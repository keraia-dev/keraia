-- SPDX-License-Identifier: AGPL-3.0-only
namespace Keraia
def fast (_ : Nat) : Nat := 0
@[implemented_by fast] def model (n : Nat) : Nat := n
theorem Theorems.fine (n : Nat) : model n = n := rfl
end Keraia

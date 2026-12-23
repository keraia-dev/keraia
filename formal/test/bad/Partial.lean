-- SPDX-License-Identifier: AGPL-3.0-only
namespace Keraia
partial def model (n : Nat) : Nat := model (n + 1)
theorem Theorems.fine : model 0 = model 0 := rfl
end Keraia

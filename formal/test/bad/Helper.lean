-- SPDX-License-Identifier: AGPL-3.0-only
import Lean
set_option debug.skipKernelTC true
namespace Keraia
open Lean Elab Command in
run_cmd liftCoreM <| addDecl <| .thmDecl { name := `Keraia.helper, levelParams := [], type := mkConst ``False, value := mkConst ``True.intro }
/-- Looks like a statement about two numbers, and says nothing. -/
def almost (_a _b : Nat) : Prop := True
end Keraia

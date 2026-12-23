-- SPDX-License-Identifier: AGPL-3.0-only
import Lean
import Lean.Replay

/-!
lean --run Check.lean MODULE...

Prints the axioms behind every theorem of the namespace `Keraia.Theorems` and fails if a declaration
of the project uses anything beyond the three axioms of Lean's own library, if the function that
runs is not the function the theorems are about, if a statement rests on a definition outside
`Model`, or if Lean's kernel does not accept every declaration once more: an option can make the
compiler skip the kernel, and leaves no trace.
-/

open Lean

def allowed : List Name := [``propext, ``Quot.sound, ``Classical.choice]

/-- Walks the terms themselves; the axioms that Lean notes down in a compiled file are not consulted. -/
partial def axiomsOf (env : Environment) (name : Name) : StateM (NameSet × NameSet) Unit := do
  if (← get).1.contains name then return
  modify fun (seen, found) => (seen.insert name, found)
  let some info := env.find? name | modify fun (seen, found) => (seen, found.insert (name ++ `missing)); return
  if info matches .axiomInfo _ then modify fun (seen, found) => (seen, found.insert name)
  for used in info.type.getUsedConstants ++ (info.value? (allowOpaque := true)).elim #[] Expr.getUsedConstants do axiomsOf env used
  if let .inductInfo i := info then for ctor in i.ctors do axiomsOf env ctor

def axioms (env : Environment) (name : Name) : List Name := ((axiomsOf env name).run ({}, {})).2.2.toList

/-- For every type `T` with several constructors Lean itself writes `T.ctorIdx` and faster code for it, `T.ctorIdx._impl`.
Both names are taken from then on. Only this pair is excused, and only while the two belong together. -/
def writtenByLean (env : Environment) (name : Name) : Bool :=
  let last : Name → String | .str _ s => s | _ => ""
  let pair (type : Name) := (env.find? type matches some (.inductInfo _)) && Compiler.getImplementedBy? env (type.str "ctorIdx") == some (type ++ `ctorIdx._impl)
  if last name == "ctorIdx" then pair name.getPrefix
  else last name == "_impl" && last name.getPrefix == "ctorIdx" && pair name.getPrefix.getPrefix

/-- Why a declaration must not be here, apart from the axioms it uses. Unsafe code and other code than the
stated one cannot prove anything false, but then the program that is tested is not the one in the theorems. -/
def suspicious (env : Environment) (name : Name) (info : ConstantInfo) : List String :=
  (if info matches .axiomInfo _ then ["is an axiom"] else [])
  ++ (if info matches .opaqueInfo _ then ["is opaque: a partial function, or one without a visible body"] else [])
  ++ if writtenByLean env name then [] else
    (if info.isUnsafe then ["is unsafe"] else [])
    ++ (if (Compiler.getImplementedBy? env name).isSome then ["runs other code than it says (implemented_by)"] else [])
    ++ (if isExtern env name then ["runs other code than it says (extern)"] else [])

/-- Everything of the project that a statement is made of. A theorem in it is a proof that some definition needs; what it says adds nothing. -/
partial def madeOf (env : Environment) (mine : NameMap ConstantInfo) (name : Name) : StateM NameSet Unit := do
  if (← get).contains name then return
  let some info := mine.find? name | return
  modify (·.insert name)
  let body := if info matches .thmInfo _ then none else info.value? (allowOpaque := true)
  for used in info.type.getUsedConstants ++ body.elim #[] Expr.getUsedConstants do madeOf env mine used
  if let .inductInfo i := info then for ctor in i.ctors do madeOf env mine ctor

/-- What a reader of the theorem and of `Model` would not have seen. -/
def buried (env : Environment) (mine : NameMap ConstantInfo) (name : Name) (info : ConstantInfo) : List (Name × Name) :=
  let moduleOf (name : Name) := ((env.getModuleIdxFor? name).map (env.header.moduleNames[·]!)).getD .anonymous
  let ((), made) := (info.type.getUsedConstants.forM (madeOf env mine)).run {}
  (made.toList.map fun used => (used, moduleOf used)).filter fun (_, module) => module != moduleOf name && !module.components.contains `Model

/-- Modules that did not come with the toolchain. Their names prove nothing: a helper can be called anything. -/
def ownModules (env : Environment) : IO NameSet := do
  let library := ((← findSysroot) / "lib").toString
  let mut own : NameSet := {}
  for module in env.header.moduleNames do
    unless (← findOLean module).toString.startsWith library do own := own.insert module
  return own

/-- Gives every declaration of the project to the kernel again, on top of what the project imports. -/
def replay (env : Environment) (own : NameSet) (mine : Array (Name × ConstantInfo)) : IO (Option String) := do
  let mut imports : Array Import := #[]
  for i in [0:env.header.moduleNames.size] do
    if own.contains env.header.moduleNames[i]! then
      for used in env.header.moduleData[i]!.imports do
        unless own.contains used.module || imports.any (·.module == used.module) do imports := imports.push used
  let base ← importModules imports {}
  try
    discard <| base.toKernelEnv.replay (.ofList mine.toList)
    return none
  catch e => return some (toString e)

unsafe def main (args : List String) : IO UInt32 := do
  if args.isEmpty then IO.eprintln "usage: lean --run Check.lean MODULE..."; return 2
  initSearchPath (← findSysroot)
  let env ← importModules (args.toArray.map ({ module := ·.toName })) {}
  let own ← ownModules env
  let mine := env.constants.fold (init := #[]) fun all name info =>
    match env.getModuleIdxFor? name with
    | some i => if own.contains env.header.moduleNames[i.toNat]! then all.push (name, info) else all
    | none => all
  let byName : NameMap ConstantInfo := mine.foldl (fun all (name, info) => all.insert name info) {}
  let mut problems : Array String := #[]
  let mut theorems : Array String := #[]
  if let some error ← replay env own mine then problems := problems.push s!"the kernel refuses a declaration: {error}"
  for (name, info) in mine do
    for why in suspicious env name info do problems := problems.push s!"{name} {why}"
    let used := axioms env name
    let wrong := used.filter (!allowed.contains ·)
    unless wrong.isEmpty do problems := problems.push s!"{name} rests on {wrong}"
    if (`Keraia.Theorems).isPrefixOf name && !name.isInternalDetail && (info matches .thmInfo _) then
      theorems := theorems.push s!"{name}: {if used.isEmpty then "no axioms" else ", ".intercalate (used.map toString)}"
      for (used, module) in buried env byName name info do problems := problems.push s!"{name} speaks of {used}, which is defined in {module}"
  for line in theorems.qsort (· < ·) do IO.println line
  if theorems.isEmpty then problems := problems.push "there are no theorems in Keraia.Theorems"
  for line in problems.qsort (· < ·) do IO.eprintln s!"error: {line}"
  IO.println s!"{theorems.size} theorems, {mine.size} declarations, {problems.size} problems"
  return if problems.isEmpty then 0 else 1

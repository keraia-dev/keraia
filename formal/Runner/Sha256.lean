-- SPDX-License-Identifier: AGPL-3.0-only

/-! SHA-256 (FIPS 180-4), so that the model can be run on real ledgers. No theorem mentions it:
theorems are about every hash function. The differential tests compare it with `node:crypto`. -/

namespace Keraia.Runner

private def roundConstants : Array UInt32 := #[
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]

private def rotr (x : UInt32) (n : UInt32) : UInt32 := (x >>> n) ||| (x <<< (32 - n))

private def pad (message : ByteArray) : ByteArray := Id.run do
  let mut out := message.push 0x80
  while out.size % 64 != 56 do out := out.push 0
  let bits := message.size * 8
  for i in [0:8] do out := out.push (bits >>> (8 * (7 - i))).toUInt8
  return out

private def compress (state : Array UInt32) (data : ByteArray) (offset : Nat) : Array UInt32 := Id.run do
  let mut w : Array UInt32 := Array.mkEmpty 64
  for i in [0:16] do
    let at_ (j : Nat) := (data.get! (offset + 4 * i + j)).toUInt32
    w := w.push ((at_ 0 <<< 24) ||| (at_ 1 <<< 16) ||| (at_ 2 <<< 8) ||| at_ 3)
  for i in [16:64] do
    let a := w[i - 15]!
    let b := w[i - 2]!
    w := w.push (w[i - 16]! + (rotr a 7 ^^^ rotr a 18 ^^^ (a >>> 3)) + w[i - 7]! + (rotr b 17 ^^^ rotr b 19 ^^^ (b >>> 10)))
  let mut s := state
  for i in [0:64] do
    let e := s[4]!
    let a := s[0]!
    let t := s[7]! + (rotr e 6 ^^^ rotr e 11 ^^^ rotr e 25) + ((e &&& s[5]!) ^^^ (~~~e &&& s[6]!)) + roundConstants[i]! + w[i]!
    let u := (rotr a 2 ^^^ rotr a 13 ^^^ rotr a 22) + ((a &&& s[1]!) ^^^ (a &&& s[2]!) ^^^ (s[1]! &&& s[2]!))
    s := #[t + u, a, s[1]!, s[2]!, s[3]! + t, e, s[5]!, s[6]!]
  return state.zipWith (· + ·) s

/-- The digest as the kernel writes it: `sha256:` and 64 hexadecimal digits. -/
def sha256 (message : ByteArray) : List Char := Id.run do
  let data := pad message
  let mut state : Array UInt32 := #[0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
  for i in [0:data.size / 64] do state := compress state data (64 * i)
  let hex (word : UInt32) := (List.range 8).map fun i => Nat.digitChar ((word.toNat >>> (4 * (7 - i))) % 16)
  return "sha256:".toList ++ state.toList.flatMap hex

end Keraia.Runner

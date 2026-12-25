/**
 * What is wrong with a file given as firmware, before it takes the place of
 * one that works. Null: an ELF for a 32-bit ARM, whole, with a program in it.
 */
export function elfProblem(bytes: Uint8Array): "not-elf" | "not-arm" | "broken" | null {
  if (bytes.length < 52 || bytes[0] !== 0x7f || bytes[1] !== 0x45 || bytes[2] !== 0x4c || bytes[3] !== 0x46) return "not-elf";
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes[4] !== 1 || bytes[5] !== 1 || v.getUint16(18, true) !== 40) return "not-arm";
  const [at, size, count] = [v.getUint32(28, true), v.getUint16(42, true), v.getUint16(44, true)];
  if (size < 32 || at + size * count > bytes.length) return "broken";
  let loads = 0;
  for (let i = 0; i < count; i++) {
    const p = at + i * size;
    if (v.getUint32(p, true) !== 1) continue;
    const length = v.getUint32(p + 16, true);
    if (v.getUint32(p + 4, true) + length > bytes.length) return "broken";
    if (length) loads++;
  }
  return loads ? null : "broken";
}

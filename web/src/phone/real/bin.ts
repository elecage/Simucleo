// The program as the board's own USB drive takes it: a plain picture of the
// flash from its first byte (what `objcopy -O binary` makes). Pure.
import { t } from "../../i18n/index.ts";
import { readElf } from "../../share/elf.ts";

const FLASH = 0x0800_0000;
const SIZE = 512 * 1024;

export function binOf(elf: Uint8Array): Uint8Array {
  const parts = readElf(elf).segments.filter((s) => s.data.length > 0);
  if (!parts.length) throw new Error(t("보드에 넣을 내용이 없습니다."));
  const start = Math.min(...parts.map((s) => s.paddr));
  const end = Math.max(...parts.map((s) => s.paddr + s.data.length));
  // (Copied to the drive, it is written from the start of the flash whatever it was made for.)
  if (start !== FLASH || end > FLASH + SIZE) throw new Error(t("플래시의 처음부터 시작하는 프로그램이 아니라서 이 방법으로는 넣을 수 없습니다."));
  const out = new Uint8Array(end - start).fill(0xff);
  for (const s of parts) out.set(s.data, s.paddr - start);
  return out;
}

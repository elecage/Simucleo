// The core's registers and a window of memory, read with every frame.
import { useEffect, useState } from "react";
import type { Runner } from "../sim/useRunner";
import { t } from "../i18n";

const hex = (v: number, w = 8) => "0x" + (v >>> 0).toString(16).toUpperCase().padStart(w, "0");

export function Registers({ runner }: { runner: Runner }) {
  const f = runner.frame;
  if (!f) return <p className="hint">{t("펌웨어를 불러오면 레지스터가 보입니다.")}</p>;
  const names = ["R0", "R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8", "R9", "R10", "R11", "R12", "SP", "LR", "PC"];
  const x = f.xpsr >>> 0;
  const flags = ["N", "Z", "C", "V", "Q"].map((n, i) => (x & (1 << (31 - i)) ? n : n.toLowerCase())).join("");
  return (
    <div className="registers">
      <table>
        <tbody>
          {names.map((n, i) => (
            <tr key={n}>
              <th>{n}</th>
              <td>{hex(f.regs[i])}</td>
              <td className="dim">{i === 15 && f.function ? `<${f.function}>` : (f.regs[i] | 0).toString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <table>
        <tbody>
          <tr><th>xPSR</th><td>{hex(x)}</td><td className="dim">{flags}</td></tr>
          <tr><th>MSP</th><td>{hex(f.msp)}</td><td /></tr>
          <tr><th>PSP</th><td>{hex(f.psp)}</td><td /></tr>
          <tr><th>{t("모드")}</th><td colSpan={2}>{f.exception ? `Handler (${f.exception})` : "Thread"}</td></tr>
          <tr><th>{t("클럭")}</th><td colSpan={2}>{(f.clockHz / 1e6).toFixed(1)} MHz</td></tr>
        </tbody>
      </table>
    </div>
  );
}

const BYTES = 256;

/** `phone`: 8 bytes in a row, and buttons to move about (no hexadecimal on the number keys). */
export function Memory({ runner, phone }: { runner: Runner; phone?: boolean }) {
  const [addrText, setAddrText] = useState("0x20000000");
  const addr = (parseInt(addrText, 16) || 0) >>> 0;
  const { readMemory, frame } = runner;
  const timeMs = frame?.timeMs;
  // Refresh with every frame while this tab is open.
  useEffect(() => {
    readMemory(addr & ~0xf, BYTES);
  }, [addr, timeMs, readMemory]);
  const mem = runner.memory;
  const cols = phone ? 8 : 16;
  const rows = [];
  if (mem) {
    for (let r = 0; r < mem.bytes.length; r += cols) {
      const chunk = Array.from(mem.bytes.slice(r, r + cols));
      rows.push(
        <tr key={r}>
          <th>{hex(mem.addr + r)}</th>
          <td>{chunk.map((b) => b.toString(16).padStart(2, "0")).join(" ")}</td>
          <td className="dim">{chunk.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("")}</td>
        </tr>,
      );
    }
  }
  const go = (a: number) => setAddrText(hex(a));
  return (
    <div className="memory">
      <label>
        {t("주소")}{" "}
        <input value={addrText} onChange={(e) => setAddrText(e.target.value)} aria-label={t("메모리 주소")} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
      </label>
      {phone ? (
        <div className="memory-go">
          <button className="icon" onClick={() => go(addr - BYTES)} aria-label={t("앞 256바이트")}>◂</button>
          <button className="icon" onClick={() => go(addr + BYTES)} aria-label={t("다음 256바이트")}>▸</button>
          <button onClick={() => go(0x20000000)}>SRAM</button>
          <button onClick={() => frame && go(frame.regs[13] & ~0xf)} disabled={!frame}>{t("스택")}</button>
          <button onClick={() => go(0x08000000)}>{t("플래시")}</button>
        </div>
      ) : (
        <span className="hint">{t(" 0x08000000 플래시 · 0x20000000 SRAM · 0x40000000 Peripheral")}</span>
      )}
      <table>
        <tbody>{rows}</tbody>
      </table>
    </div>
  );
}

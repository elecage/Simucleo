// The virtual COM port's console and the phone paired with an HC-05: used by
// the bottom panel and by the phone screen (src/phone).
import { useEffect, useRef, useState, type ReactNode } from "react";
import { btLinked, type Runner } from "../sim/useRunner";
import { t } from "../i18n";

export function Console({ runner, children }: { runner: Runner; children?: ReactNode }) {
  const out = useRef<HTMLPreElement>(null);
  const [line, setLine] = useState("");
  useEffect(() => {
    out.current?.scrollTo(0, out.current.scrollHeight);
  }, [runner.console]);
  return (
    <div className="console">
      <pre ref={out} data-testid="console-output">
        {runner.console || <span className="hint">{t("USART2(PA2/PA3)로 보낸 내용이 여기에 나옵니다. 115200 baud")}</span>}
      </pre>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          runner.sendConsole(line + "\r\n");
          setLine("");
        }}
      >
        <input
          value={line}
          onChange={(e) => setLine(e.target.value)}
          placeholder={t("입력 후 Enter (CR LF와 함께 전송)")}
          aria-label={t("콘솔 입력")}
        />
        <button type="button" onClick={runner.clearConsole}>
          {t("지우기")}
        </button>
      </form>
      {children}
    </div>
  );
}

/** The phone paired with an HC-05: a chat over the module's UART. */
export function Phone({ runner, part }: { runner: Runner; part: string }) {
  const chat = runner.bluetooth[part];
  const out = useRef<HTMLDivElement>(null);
  const [line, setLine] = useState("");
  useEffect(() => {
    out.current?.scrollTo(0, out.current.scrollHeight);
  }, [chat.messages]);
  const s = chat.status;
  const linked = btLinked(s);
  const garbled = chat.messages.some((m) => m.garbled);
  const mismatch = s.mcuBaud !== null && Math.abs(s.mcuBaud / s.baud - 1) > 0.03;
  const wiring = s.txUsart
    ? `${s.txUsart} TX → RXD${s.rxUsart ? `, TXD → ${s.rxUsart} RX` : t(" (TXD는 MCU RX에 연결 안 됨)")}`
    : t("MCU의 USART TX가 RXD에 연결되지 않았습니다");
  return (
    <div className="phone" data-testid="bt-phone" data-part={part}>
      <div className="phone-bar">
        <b>📱 {s.name}</b>
        <span className={linked ? "bt-status on" : "bt-status"} data-testid="bt-status">
          {!s.powered ? t("모듈 전원 없음") : s.atMode ? t("AT 모드 (38400 baud)") : s.connected ? t("연결됨") : t("연결 안 됨")}
        </span>
        <button
          onClick={() => runner.bluetoothConnect(part, !s.connected)}
          disabled={!s.powered || s.atMode}
          aria-label={s.connected ? t("블루투스 연결 끊기") : t("블루투스 연결")}
        >
          {s.connected ? t("연결 끊기") : t("연결")}
        </button>
        <span className="hint">
          {wiring}{t(" · 모듈 {baud} baud", { baud: s.baud })}{s.mcuBaud ? ` · MCU ${Math.round(s.mcuBaud)} baud` : ""}
        </span>
        <button type="button" onClick={() => runner.clearBluetooth(part)}>
          {t("지우기")}
        </button>
      </div>
      {s.swapped && (
        <p className="bt-warn" role="alert">
          {t("⚠ MCU의 TX가 모듈의 TXD에 연결되어 있습니다. TX는 상대의 RX로 — MCU TX → 모듈 RXD, 모듈 TXD → MCU RX로 교차해서 연결하세요.")}
        </p>
      )}
      {(mismatch || garbled) && (
        <p className="bt-warn" role="alert" data-testid="bt-baud-warning">
          {t("⚠ 글자가 깨집니다: 보레이트가 맞지 않습니다 (모듈 {baud} baud{firmware}). 펌웨어의 BaudRate나 부품의 baud 속성을 맞추세요.", {
            baud: s.baud,
            firmware: s.mcuBaud ? t(", 펌웨어 {baud} baud", { baud: Math.round(s.mcuBaud) }) : "",
          })}
        </p>
      )}
      <div className="chat" ref={out} data-testid="bt-chat">
        {chat.messages.length === 0 && (
          <p className="hint">
            {linked
              ? t("MCU가 보낸 내용이 여기에 나옵니다. 아래에 입력하면 MCU의 RX로 갑니다.")
              : t("'연결'을 누르면 휴대폰이 HC-05에 연결되고 STATE가 High가 됩니다.")}
          </p>
        )}
        {chat.messages.map((m, i) => (
          <div key={i} className={`bubble ${m.from}${m.garbled ? " garbled" : ""}`} data-from={m.from}>
            {m.text}
          </div>
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!line) return;
          runner.bluetoothSend(part, line);
          setLine("");
        }}
      >
        <input
          value={line}
          onChange={(e) => setLine(e.target.value)}
          placeholder={linked ? t("메시지 입력 후 Enter (CR LF와 함께 전송)") : t("먼저 '연결'을 누르세요")}
          aria-label={t("블루투스 메시지")}
        />
        <button type="submit">{t("보내기")}</button>
      </form>
    </div>
  );
}

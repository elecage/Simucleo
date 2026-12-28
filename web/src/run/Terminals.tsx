// The virtual COM port's console and the phone paired with an HC-05: used by
// the bottom panel and by the phone screen (src/phone). So are the terminal of
// the PC on the MCU's own USB, and the USB keyboard.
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

const CLASS: Record<string, () => string> = {
  serial: () => t("시리얼 포트"),
  keyboard: () => t("키보드"),
  mouse: () => t("마우스"),
  hid: () => t("HID 장치"),
  other: () => t("드라이버 없음"),
};

const hex4 = (n: number) => n.toString(16).toUpperCase().padStart(4, "0");

/** The other end of the MCU's USB cable: a PC with a terminal, or a keyboard. */
export function Usb({ runner, part }: { runner: Runner; part: string }) {
  const { status: s, text } = runner.usb[part];
  const out = useRef<HTMLPreElement>(null);
  const [line, setLine] = useState("");
  useEffect(() => {
    out.current?.scrollTo(0, out.current.scrollHeight);
  }, [text]);
  const i = s.info;
  const state = s.keyboard
    ? s.ready ? t("연결됨") : t("연결 안 됨")
    : { unplugged: t("장치 없음"), enumerating: t("장치 인식 중"), ready: t("장치 연결됨"), failed: t("인식 실패") }[i!.state];
  const typing = s.ready && (s.keyboard || i!.class === "serial");
  return (
    <div className="console" data-testid="usb-terminal" data-part={part}>
      <div className="phone-bar">
        <b>{s.keyboard ? t("⌨ USB 키보드") : "💻 PC"}</b>
        <span className={s.ready ? "bt-status on" : "bt-status"} data-testid="usb-status">{state}</span>
        <span className="hint" data-testid="usb-device">
          {i && i.state !== "unplugged" && i.vid + i.pid > 0 && `${i.product || t("이름 없는 장치")} (${hex4(i.vid)}:${hex4(i.pid)})${i.manufacturer && ` · ${i.manufacturer}`}`}
          {i?.state === "ready" && ` · ${CLASS[i.class]()}`}
          {s.mouse && ` · x ${s.mouse[0]}, y ${s.mouse[1]}`}
        </span>
      </div>
      {i?.state === "failed" && (
        <p className="bt-warn" role="alert">
          {t("⚠ PC가 장치를 인식하지 못했습니다. 요청 {request}에 올바른 응답이 없었습니다. 디스크립터와 엔드포인트 0의 처리를 확인하세요. 리셋하면 다시 시도합니다.", { request: i.failedAt ?? "?" })}
        </p>
      )}
      {!s.keyboard && (
        <pre ref={out} data-testid="usb-output">
          {text || (
            <span className="hint">
              {i!.state === "unplugged"
                ? t("펌웨어가 USB 장치를 시작하면 PC가 인식합니다. D−는 PA11, D+는 PA12입니다.")
                : t("장치가 PC로 보낸 내용이 여기에 나옵니다.")}
            </span>
          )}
        </pre>
      )}
      {s.keyboard && (
        <p className="hint">
          {s.ready ? t("입력한 글자가 한 글자씩 눌렀다 떼는 키로 보드에 전달됩니다. 영문자·숫자·기호만 됩니다.") : t("펌웨어가 USB 호스트를 시작하고 키보드를 설정하면 입력할 수 있습니다. VBUS는 5V에 연결하세요.")}
        </p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!typing) return;
          runner.usbSend(part, line + (s.keyboard ? "\n" : "\r\n"));
          setLine("");
        }}
      >
        <input
          value={line}
          onChange={(e) => setLine(e.target.value)}
          disabled={!typing}
          placeholder={typing ? t("입력 후 Enter") : t("아직 입력할 수 없습니다")}
          aria-label={s.keyboard ? t("키보드 입력") : t("USB 시리얼 입력")}
        />
        {!s.keyboard && (
          <button type="button" onClick={() => runner.clearUsb(part)}>
            {t("지우기")}
          </button>
        )}
      </form>
    </div>
  );
}

/** Tab names of the USB parts. */
export function usbTabs(runner: Runner): [`usb:${string}`, string][] {
  const ids = Object.keys(runner.usb).sort();
  return ids.map((id) => {
    const name = runner.usb[id].status.keyboard ? t("USB 키보드") : "USB (PC)";
    return [`usb:${id}`, ids.length > 1 ? `${name} · ${id}` : name];
  });
}

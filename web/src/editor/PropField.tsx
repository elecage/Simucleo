// One property of a part as a form field: a choice, a resistance or free
// text. (Quantities with a range are sliders, drawn by each screen.)
import { colorCode, eSeries, formatOhms, parseOhms, type BandCount } from "../parts/ohms";
import { t } from "../i18n";

export const PROP_LABEL: Record<string, string> = {
  bands: t("색띠 수"),
  card: t("안테나 위 카드 (0 없음 · 1 카드 A · 2 카드 B · 3 키 태그 · 4 NFC 스티커)"),
  tolerance: t("오차"),
  tempco: t("온도계수 (ppm/K, 6띠)"),
  color: t("색"),
  common: t("공통 단자"),
  address: t("I2C 주소"),
  size: t("카드 용량 (MB)"),
  model: t("모델"),
  layout: t("모양"),
  count: t("LED 수"),
  beta: t("B 상수"),
  serial: t("ROM 번호 (비우면 자동)"),
  baud: t("통신 속도 (baud)"),
  trigger: t("켜지는 신호"),
  mode: t("모드 (H 다시 감지하면 연장 · L 한 번만)"),
  person: t("사람 위치 (0–1)"),
  cable: t("USB 케이블"),
  jumpers: t("ENA·ENB 점퍼"),
  tab: t("보호 필름 색 (모델 구분)"),
  unplugged: t("열전대 뽑힘 (0 꽂힘 · 1 뽑힘)"),
  reversed: t("극성 뒤바뀜 (0 바름 · 1 뒤바뀜)"),
  short: t("단락"),
  term: t("종단 저항 120 Ω"),
  osc: t("수정 발진자"),
  full: t("손잡이 최대 눈금 (g)"),
  track: t("트랙 (oval·curves 선, room·corridor 벽, empty 빈 탁자)"),
};

export const COLOR_NAME: Record<string, string> = {
  black: t("검정"), brown: t("갈색"), red: t("빨강"), orange: t("주황"), yellow: t("노랑"), green: t("초록"), blue: t("파랑"),
  violet: t("보라"), grey: t("회색"), white: t("흰색"), gold: t("금색"), silver: t("은색"), pink: t("분홍"),
};

/** Parsed resistance, its colour code in words and its E series. */
function OhmsInfo({ r, props }: { r: number | null; props: Record<string, string | number> }) {
  if (!r) {
    return (
      <span className="error" data-testid="ohms-parsed">
        {t("알 수 없는 값 (예: 220, 4.7k, 4k7, 1M)")}
      </span>
    );
  }
  const n = Number(props.bands);
  const bands = (n === 3 || n === 5 || n === 6 ? n : 4) as BandCount;
  const code = colorCode(r, bands, String(props.tolerance), String(props.tempco));
  const series = eSeries(r);
  return (
    <span className="dim" data-testid="ohms-parsed">
      {formatOhms(r)} · {code.colors.map((c) => COLOR_NAME[c] ?? c).join("-")}
      <br />
      {series ? t("표준값 {series}", { series }) : t("E 계열 표준값이 아닙니다")}
      {code.rounded && (
        <>
          <br />
          <span className="error">
            {t("{bands}띠로는 {value}로 표시됩니다 (유효숫자 {digits}자리)", { bands, value: formatOhms(code.coded), digits: bands >= 5 ? 3 : 2 })}
          </span>
        </>
      )}
      {code.outOfRange && (
        <>
          <br />
          <span className="error">{t("색띠로 나타낼 수 있는 범위를 벗어났습니다")}</span>
        </>
      )}
      {bands === 3 && (
        <>
          <br />
          {t("3띠는 오차 띠가 없습니다 (±20%)")}
        </>
      )}
    </span>
  );
}

/** Resistor: tolerance has no band on 3-band parts, the temperature coefficient only on 6-band parts. */
export function propApplies(name: string, props: Record<string, string | number>): boolean {
  const bands = String(props.bands ?? "");
  return !((name === "tolerance" && bands === "3") || (name === "tempco" && bands !== "6"));
}

interface Props {
  name: string;
  value: string | number;
  /** All of the part's properties (a resistor's colour bands depend on several). */
  props: Record<string, string | number>;
  options?: string[];
  onChange: (value: string) => void;
}

export function PropField({ name, value, props, options, onChange }: Props) {
  if (name === "ohms") {
    // Any value: typed, or picked from common ones.
    return (
      <label className="prop">
        {t("저항값 (Ω)")}
        <input value={String(value)} onChange={(e) => onChange(e.target.value)} list="ohms-list" aria-label={name} />
        <datalist id="ohms-list">
          {options?.map((o) => <option key={o} value={o} />)}
        </datalist>
        <OhmsInfo r={parseOhms(value)} props={props} />
      </label>
    );
  }
  return (
    <label className="prop">
      {PROP_LABEL[name] ?? name}
      {options ? (
        <select value={String(value)} onChange={(e) => onChange(e.target.value)} aria-label={name}>
          {[...new Set([...options, String(value)])].map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      ) : (
        <input value={String(value)} onChange={(e) => onChange(e.target.value)} aria-label={name} />
      )}
    </label>
  );
}

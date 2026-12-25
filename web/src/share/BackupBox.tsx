// "백업·옮기기": everything kept in this browser to a file, and back.
import { useEffect, useRef, useState } from "react";
import { lang, t } from "../i18n";
import { PART_BY_KIND } from "../parts";
import { handOver } from "../phone/handOver";
import { counts, readBackup, writeBackup, type Entries } from "./backup";
import { backedUp, gather, lastBackup, putBack } from "./backupStore";
import { fmtBytes } from "./link";

const when = (at: number | string) => new Date(at).toLocaleString(lang() === "ko" ? "ko-KR" : "en-US", { dateStyle: "medium", timeStyle: "short" });

interface Props {
  /** A backup file opened elsewhere. */
  file?: File;
  /** On the PC screen: to the phone's, which has most of what is in a backup. */
  onPhone?: () => void;
  /** Something came back: the lists are to be read again. */
  onBack: () => void;
  onClose: () => void;
}

function What({ e }: { e: Entries }) {
  const n = counts(e);
  return (
    <ul className="share-summary" data-testid="backup-counts">
      <li>{t("내 회로와 과제 {n}개", { n: n.circuits })}</li>
      <li>{t("고친 예제와 실습 {n}개", { n: n.others })}</li>
      <li>{t("내 레슨 {n}개", { n: n.lessons })}</li>
      <li>{t("수업 묶음 {n}개", { n: n.courses })}</li>
      <li>{t("모은 결과 {n}개", { n: n.results })}</li>
      {n.rosters > 0 && <li>{t("우리 반 명단 {n}개", { n: n.rosters })}</li>}
    </ul>
  );
}

export function BackupBox({ file, onPhone, onBack, onClose }: Props) {
  const [here, setHere] = useState<Entries | null>(null);
  const [last, setLast] = useState<number>();
  const [size, setSize] = useState(0);
  const [found, setFound] = useState<{ at: string; entries: Entries; bad: number } | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const look = async () => {
    setHere(await gather());
    setLast(await lastBackup());
  };
  const read = async (f: File) => {
    setSaid(null);
    setWrong(null);
    setFound(null);
    try {
      setFound(await readBackup(await f.text(), PART_BY_KIND));
    } catch (e) {
      setWrong((e as Error).message);
    }
  };
  useEffect(() => {
    void look();
    if (file) void read(file);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    const now = new Date();
    const blob = new Blob([writeBackup(await gather(), now.toISOString())], { type: "application/json" });
    setSize(blob.size);
    await handOver(`simucleo-backup-${now.toISOString().slice(0, 10)}.json`, blob);
    await backedUp();
    await look();
  };
  const restore = async () => {
    try {
      const n = await putBack(found!.entries);
      setSaid(n ? t("되살렸습니다. 원래 있던 것도 그대로 남아 있습니다.") : t("백업에 든 것이 이미 모두 있습니다."));
      setFound(null);
      await look();
      onBack();
    } catch {
      setWrong(t("저장 공간이 부족하거나 이 브라우저가 저장을 막고 있어 되살리지 못했습니다."));
    }
  };
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={t("백업·옮기기")} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="overlay-box share-box receive-box backup-box">
        <header>
          <b>{t("🧳 백업·옮기기")}</b>
          <button className="close" onClick={onClose} aria-label={t("닫기")}>×</button>
        </header>
        <div className="share-main">
          {said && <p role="status" className="backup-said">✔ {said}</p>}
          {said && onPhone && (
            <p className="hint">
              {t("레슨은 이 화면의 ‘내 레슨’에, 회로·수업 묶음·모은 결과는 폰 화면의 ‘내 것’에 있습니다.")} <button onClick={onPhone}>{t("폰 화면에서 열기")}</button>
            </p>
          )}
          {wrong && <p role="alert" className="error">{wrong}</p>}
          {found ? (
            <>
              <p>{t("이 백업에 든 것:")} {found.at && <span className="dim">{when(found.at)}</span>}</p>
              <What e={found.entries} />
              {found.bad > 0 && <p className="hint warn">{t("읽을 수 없는 항목 {n}개는 뺍니다.", { n: found.bad })}</p>}
              <p className="hint">{t("지금 있는 것은 지우지 않고 백업과 합칩니다. 같은 회로의 내용이 서로 다르면 나중에 고친 쪽이 열리고, 다른 쪽은 ‘이전 상태’에 남습니다.")}</p>
              <div className="share-row">
                <button className="primary" onClick={() => void restore()}>{t("되살리기")}</button>
                <button onClick={() => setFound(null)}>{t("취소")}</button>
              </div>
            </>
          ) : (
            <>
              <p className="hint">{t("직접 만든 회로와 레슨은 이 브라우저에만 저장됩니다. 브라우저 데이터를 지우거나 폰을 바꾸기 전에 파일로 저장하세요. 다른 폰이나 PC에서 그 파일을 열면 되살릴 수 있습니다.")}</p>
              {onPhone && <p className="hint warn">{t("PC 화면에서 지금 만드는 회로는 백업에 들어가지 않습니다. 화면 위의 ‘저장’으로 따로 저장하세요.")}</p>}
              {here && <What e={here} />}
              <p className="hint">{last ? t("마지막 백업: {when}", { when: when(last) }) : t("아직 백업한 적이 없습니다.")}{size > 0 && ` (${fmtBytes(size)})`}</p>
              <div className="share-row">
                <button className="primary" disabled={!here?.size} onClick={() => void save()}>{t("백업 파일 만들기")}</button>
                <button onClick={() => input.current?.click()}>{t("백업 파일 열기")}</button>
              </div>
              <p className="hint">{t("파일에는 학생 이름과 결과도 들어 있습니다. 다른 사람에게 보내지 마세요. ‘이전 상태’ 목록은 들어가지 않습니다.")}</p>
            </>
          )}
          <input
            ref={input}
            type="file"
            hidden
            data-testid="backup-input"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void read(f);
            }}
          />
        </div>
      </div>
    </div>
  );
}

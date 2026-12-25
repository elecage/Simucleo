// "🔗 공유" and "선생님께 보내기" (M30): the project as a link and, when it
// fits, a QR code. The link is built in the browser; nothing is uploaded.
import { useEffect, useMemo, useState } from "react";
import type { Project } from "../editor/model";
import type { ResultsFile } from "../lessons/progress";
import { CHAT_SAFE_CHARS, encodeShare, fmtBytes, MAX_LINK_CHARS, shareUrl, type Encoded } from "./link";
import { encodeQr, qrPath, QR_MAX_BYTES } from "./qr";
import type { Strip } from "./elf";
import type { Lesson } from "../lessons/types";
import type { Reply } from "./reply";
import type { Course } from "./course";
import type { Task } from "./task";
import { t } from "../i18n";

export interface ShareFirmware {
  name: string;
  example?: string;
  bytes?: Uint8Array;
}

interface Props {
  project: Project;
  name: string;
  firmware?: ShareFirmware;
  /** The lesson open now, if any. */
  lesson?: { id: string; title: string };
  /** A sealed results file ("선생님께 보내기"). */
  result?: ResultsFile;
  /** "teacher": opened from the lesson panel, the result in by default. */
  mode?: "share" | "teacher";
  /** Sent as a task ("과제 내기"). */
  task?: Task;
  /** A lesson to send; the project is of no matter then. */
  made?: Lesson;
  /** A teacher's answer: likewise. */
  reply?: Reply;
  /** Lessons and tasks in an order: likewise. */
  course?: Course;
  /** `result` is of a task: it is what the link is for. */
  ofTask?: boolean;
  /** Not for a task: a project file does not hold it. */
  onSaveFile?(): void;
  onClose(): void;
}

/** Whoever opens the link gets the screen of their own device. */
function anyScreen(href: string): string {
  const url = new URL(href);
  url.searchParams.delete("view");
  return url.href;
}
const num = (n: number) => n.toLocaleString("ko-KR");

export function ShareDialog({ project, name, firmware, lesson, result, mode = "share", task, made, reply, course, ofTask, onSaveFile, onClose }: Props) {
  const uploaded = !!firmware && !firmware.example && !!firmware.bytes;
  const [withFirmware, setWithFirmware] = useState(true);
  const [stripDebug, setStripDebug] = useState(true);
  const [keepSymbols, setKeepSymbols] = useState(true);
  const [withLesson, setWithLesson] = useState(true);
  const [withResult, setWithResult] = useState(true);
  const [built, setBuilt] = useState<{ url: string; enc: Encoded } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const strip: Strip = !stripDebug ? "none" : keepSymbols ? "debug" : "all";

  useEffect(() => {
    let live = true;
    setCopied(false);
    const fw = firmware && (firmware.example || (uploaded && withFirmware)) ? firmware : undefined;
    encodeShare({
      project,
      name,
      firmware: fw,
      strip,
      lesson: lesson && withLesson ? lesson.id : undefined,
      result: result && withResult ? result : undefined,
      task,
      made,
      reply,
      course,
    }).then(
      (enc) => {
        if (!live) return;
        setBuilt({ url: shareUrl(anyScreen(location.href), enc.fragment), enc });
        setError(null);
      },
      (e: Error) => live && (setBuilt(null), setError(e.message)),
    );
    return () => {
      live = false;
    };
  }, [project, name, firmware, uploaded, withFirmware, strip, lesson, withLesson, result, withResult, task, made, reply, course]);
  /** The link is for that alone; the project is of no matter. */
  const alone = !!made || !!reply || !!course;

  const url = built?.url ?? "";
  const tooLong = url.length > MAX_LINK_CHARS;
  const qr = useMemo(() => (url && url.length <= QR_MAX_BYTES ? encodeQr(new TextEncoder().encode(url), "M") : null), [url]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      const area = document.querySelector<HTMLTextAreaElement>("[data-testid=share-link]");
      area?.select();
      document.execCommand("copy");
    }
    setCopied(true);
  };
  const parts = project.parts.length;
  const wires = project.wires.length;
  const title = course ? t("🎒 수업 묶음 보내기") : made ? t("📖 레슨 보내기") : reply ? t("💬 답장 보내기") : task ? t("📝 과제 보내기") : mode === "teacher" ? t("📤 선생님께 보내기") : t("🔗 링크·QR로 공유");

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={mode === "teacher" ? t("선생님께 보내기") : t("공유")} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="overlay-box share-box">
        <header>
          <b>{title}</b>
          <button className="close" onClick={onClose} aria-label={t("공유 닫기")}>
            ×
          </button>
        </header>
        <div className="share-body">
          <div className="share-main">
            {task && <p className="hint">{t("학생이 링크를 열거나 QR을 찍으면 과제가 열립니다. 학생이 ‘선생님께 보내기’로 돌려준 링크를 열면 결과가 모입니다.")}</p>}
            {made && <p className="hint">{t("받은 사람이 링크를 열거나 QR을 찍으면 ‘내 레슨’에 담기고, 단계별로 따라 할 수 있습니다. 레슨을 고치면 다시 보내야 합니다.")}</p>}
            {course && <p className="hint">{t("받은 사람이 링크를 열면 폰 화면의 ‘내 것’에 담기고, 목차를 보며 차례대로 할 수 있습니다. 묶음을 고치면 다시 보내야 합니다.")}</p>}
            {reply && <p className="hint">{t("이 링크를 {name}에게 보내세요. 과제를 하던 폰에서 열면 그 과제의 맨 위에 답장이 나옵니다.", { name: reply.student || t("학생") })}</p>}
            {!alone && <p className="hint">
              {t("링크를 연 사람의 브라우저에서 이 회로가 그대로 열립니다. 내용은 주소의")} <code>#</code>{" "}
              {t("뒤에 들어 있어 어느 서버로도 전송되지 않지만, 링크가 있는 사람은 누구나 볼 수 있습니다.")}
            </p>}
            <ul className="share-summary" data-testid="share-summary">
              {course && <li>{t("수업 묶음:")} <b>{course.title}</b> · {t("{n}개", { n: course.items.length })}</li>}
              {made && <li>{t("레슨:")} <b>{made.title}</b> · {t("{n}단계", { n: made.steps.length })}</li>}
              {reply && <li className="share-text">“{reply.text}”</li>}
              {task && <li>{t("과제:")} <b>{task.title}</b> · {t("확인할 것 {n}개", { n: task.goals.length + task.wiring.length })}</li>}
              {!alone && <><li>
                {t("프로젝트")} <b>{name || t("(이름 없음)")}</b> · {t("부품 {parts}개 · 와이어 {wires}개", { parts, wires })}
              </li>
              <li>
                {t("펌웨어:")}{" "}
                {!firmware
                  ? t("없음")
                  : firmware.example
                    ? t("예제 {name} (이름만 넣음 — 받는 쪽 앱에 들어 있음)", { name: firmware.example })
                    : uploaded && withFirmware && built
                      ? `${firmware.name} ${fmtBytes(built.enc.elfOriginalBytes)}${built.enc.elfBytes !== built.enc.elfOriginalBytes ? ` → ${fmtBytes(built.enc.elfBytes)}` : ""}`
                      : t("{name} (넣지 않음)", { name: firmware.name })}
              </li></>}
              {project.code && (
                <li data-testid="share-code">
                  {t("코드:")} {project.code.files.map((f) => f.path.split("/").pop()).join(", ")} {t("(소스만 넣음 — 받는 쪽에서 빌드)")}
                </li>
              )}
              {lesson && withLesson && <li>{t("실습:")} {lesson.title}</li>}
              {result && withResult && (
                <li>
                  {ofTask ? (
                    <>{t("과제 결과:")} <b>{result.student}</b> · {result.lessons[0].passed}/{result.lessons[0].total}</>
                  ) : (
                    <>{t("실습 결과:")} {result.student || t("(이름 없음)")} · {t("실습 {n}개 (SHA-256 해시 포함)", { n: result.lessons.length })}</>
                  )}
                </li>
              )}
            </ul>
            <div className="share-options">
              {uploaded && (
                <>
                  <label>
                    <input type="checkbox" checked={withFirmware} onChange={(e) => setWithFirmware(e.target.checked)} /> {t("올린 펌웨어(ELF) 넣기")}
                  </label>
                  <label title={t("DWARF 디버그 정보를 빼고 실행에 필요한 부분(로드 세그먼트)만 넣습니다")}>
                    <input type="checkbox" checked={stripDebug} disabled={!withFirmware} onChange={(e) => setStripDebug(e.target.checked)} /> {t("디버그 정보 빼기")}
                    <span className="dim"> {t("(링크가 훨씬 짧아짐, 받는 쪽에서 소스 보기·변수 보기는 안 됨)")}</span>
                  </label>
                  <label title={t("Error_Handler 감지와 RTOS 보기에 쓰는 함수·변수 이름")}>
                    <input type="checkbox" checked={keepSymbols} disabled={!withFirmware || !stripDebug} onChange={(e) => setKeepSymbols(e.target.checked)} /> {t("기호표(함수·변수 이름) 남기기")}
                  </label>
                </>
              )}
              {lesson && (
                <label>
                  <input type="checkbox" checked={withLesson} onChange={(e) => setWithLesson(e.target.checked)} /> {t("지금 실습({title}) 함께 열기", { title: lesson.title })}
                </label>
              )}
              {result && !ofTask && (
                <label>
                  <input type="checkbox" checked={withResult} onChange={(e) => setWithResult(e.target.checked)} /> {t("실습 결과 넣기 (선생님용 모아보기에서 검증)")}
                </label>
              )}
            </div>
            {error && (
              <div className="error" role="alert">
                {t("링크를 만들지 못했습니다:")} {error}
              </div>
            )}
            {built && !tooLong && (
              <>
                <textarea className="share-link" data-testid="share-link" readOnly value={url} rows={3} onFocus={(e) => e.target.select()} aria-label={t("공유 링크")} />
                <div className="share-row">
                  <button onClick={() => void copy()} className="primary">
                    {copied ? t("✓ 복사됨") : t("링크 복사")}
                  </button>
                  {navigator.canShare?.({ url }) && window.matchMedia("(pointer: coarse)").matches && (
                    <button onClick={() => void navigator.share({ title: name, url }).catch(() => {})}>{t("메신저로 보내기")}</button>
                  )}
                  <span className="dim" data-testid="share-size" data-chars={url.length}>
                    {t("링크 {n}자 · 내용 {size}", { n: num(url.length), size: fmtBytes(built.enc.rawBytes) })}
                    {built.enc.compressed ? ` → ${t("압축 {size}", { size: fmtBytes(built.enc.packedBytes) })}` : ` ${t("(압축 안 함: 이 브라우저에 압축 기능이 없음)")}`}
                  </span>
                </div>
                {url.length > CHAT_SAFE_CHARS && (
                  <p className="hint warn" data-testid="share-long">
                    {t(
                      '⚠ 링크가 깁니다({n}자). 메일·학급 게시판·브라우저 주소창에는 괜찮지만 일부 메신저나 문자는 긴 링크를 자릅니다. 잘리면 받는 쪽에서 "링크가 손상되었습니다"라고 나옵니다. 그럴 때는 파일로 저장해 보내세요.',
                      { n: num(url.length) },
                    )}
                  </p>
                )}
              </>
            )}
            {built && tooLong && (
              <p className="error" data-testid="share-too-long">
                {t("링크로 보내기에는 너무 큽니다({n}자, 브라우저 한도 약 {max}자). 디버그 정보를 빼거나 파일로 저장해 보내세요.", {
                  n: num(url.length),
                  max: num(MAX_LINK_CHARS),
                })}
              </p>
            )}
            {onSaveFile && (
              <div className="share-row">
                <button onClick={onSaveFile} title={course ? t("받은 사람은 ‘파일 열기’로 엽니다") : t("프로젝트 파일(.simucleo.json)로 저장해 메일·드라이브로 보냅니다")}>
                  {t("💾 파일로 저장")}
                </button>
              </div>
            )}
          </div>
          <div className="share-qr-box">
            {qr ? (
              <figure>
                <svg
                  className="share-qr"
                  data-testid="share-qr"
                  data-version={qr.version}
                  data-ecc={qr.ecc}
                  viewBox={`0 0 ${qr.size + 8} ${qr.size + 8}`}
                  role="img"
                  aria-label={t("공유 링크 QR 코드")}
                  shapeRendering="crispEdges"
                >
                  <rect width={qr.size + 8} height={qr.size + 8} fill="#fff" />
                  <path d={qrPath(qr)} fill="#000" />
                </svg>
                <figcaption className="dim">
                  {t("휴대폰·태블릿 카메라로 찍으면 열립니다 (QR 버전 {version}, 오류 정정 {ecc})", { version: qr.version, ecc: qr.ecc })}
                </figcaption>
              </figure>
            ) : (
              built && (
                <p className="hint" data-testid="share-no-qr">
                  {t(
                    "QR 코드 없음: QR 코드에는 약 {max}자까지만 들어가는데 이 링크는 {n}자입니다. 예제 펌웨어를 쓰는 회로는 보통 QR에 들어가지만, 직접 올린 펌웨어는 디버그 정보를 빼도 대개 너무 큽니다. 링크를 복사해 보내거나 파일로 저장하세요.",
                    { max: num(QR_MAX_BYTES), n: num(url.length) },
                  )}
                </p>
              )
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

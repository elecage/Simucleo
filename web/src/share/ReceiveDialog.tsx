// Opening a share link (M30): what the link holds, and nothing replaced
// until the receiver says "열기". Every string here comes from the link and
// is shown as text only.
import { fmtBytes, type Received } from "./link";
import { t } from "../i18n";

interface Props {
  incoming: { received?: Received; error?: string };
  /** The receiver's project, as it would be lost. */
  current: { name: string; parts: number; wires: number; dirty: boolean };
  /** Title of the link's lesson in this browser, or null if it has none. */
  lessonTitle: string | null;
  onOpen(): void;
  onCancel(): void;
  onSaveCurrent(): void;
  /** Add the link's lesson result to the teacher view (without opening the project). */
  onAddResult?: () => void;
  /** The link's task: `started` here before; `onPhone`: only the phone screen can open it. */
  task?: { started?: boolean; /** Chosen in a course, not from a link. */ inCourse?: boolean; onPhone?: () => void; /** What is given has changed since it was started: from the start again. */ onFresh?: () => void };
}

const BADGE: Record<string, string> = { verified: t("✅ 검증됨"), tampered: t("⚠ 변조됨"), unverified: t("검증 안 됨") };
const STRIP: Record<string, string> = { none: "", debug: t(", 디버그 정보 뺌"), all: t(", 디버그 정보·기호표 뺌") };
const cut = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n)}…` : s);

export function ReceiveDialog({ incoming, current, lessonTitle, onOpen, onCancel, onSaveCurrent, onAddResult, task }: Props) {
  const r = incoming.received;
  /** A result from a student, for the teacher: collecting it is what the link is for. */
  const collect = !!r?.result?.file && !!onAddResult;
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={task?.inCourse ? t("고친 과제 열기") : t("공유 링크 열기")}>
      <div className="overlay-box share-box receive-box">
        <header>
          <b>{task?.inCourse ? t("고친 과제 열기") : t("🔗 공유 링크 열기")}</b>
        </header>
        <div className="share-main">
          {!r ? (
            <>
              <p className="error" role="alert" data-testid="receive-error">
                {t("이 링크를 열 수 없습니다:")} {incoming.error}
              </p>
              <p className="hint">{t("지금 프로젝트는 그대로입니다.")}</p>
              <div className="share-row">
                <button onClick={onCancel}>{t("닫기")}</button>
              </div>
            </>
          ) : (
            <>
              {!task?.inCourse && <p>{t("이 링크에 든 것:")}</p>}
              <ul className="share-summary" data-testid="receive-summary">
                {r.task && (
                  <li data-testid="receive-task">
                    📝 {t("과제:")} <b>{cut(r.task.title, 60)}</b> · {t("확인할 것 {n}개", { n: r.task.goals.length + r.task.wiring.length })}
                  </li>
                )}
                <li>
                  {t("프로젝트")} <b data-testid="receive-name">{cut(r.loaded.name ?? t("(이름 없음)"))}</b> ·{" "}
                  {t("부품 {parts}개 · 와이어 {wires}개", { parts: r.loaded.project.parts.length, wires: r.loaded.project.wires.length })}
                  {r.loaded.project.scope ? ` · ${t("파형 설정")}` : ""}
                </li>
                <li data-testid="receive-firmware">
                  {t("펌웨어:")}{" "}
                  {!r.loaded.firmware
                    ? t("없음")
                    : r.elf
                      ? t("{name} (링크에 든 ELF {size}{strip})", { name: cut(r.loaded.firmware.name, 60), size: fmtBytes(r.elf.size), strip: STRIP[r.elf.strip] })
                      : t("예제 {name}", { name: cut(r.loaded.firmware.example ?? "", 60) })}
                </li>
                {r.lesson && <li>{t("실습:")} {lessonTitle ?? t("{id} (이 브라우저에 없는 실습이라 열지 않음)", { id: r.lesson })}</li>}
                {r.result && (
                  <li data-testid="receive-result">
                    {task && r.result.file?.lessons[0]?.title ? `${cut(String(r.result.file.lessons[0].title), 60)}:` : t("실습 결과:")}{" "}
                    {r.result.file ? (
                      <>
                        {cut(r.result.file.student || t("(이름 없음)"), 40)} ·{" "}
                        {task && r.result.file.lessons.length === 1 ? `${r.result.file.lessons[0].checks.filter((c) => c.pass && !c.pending).length}/${r.result.file.lessons[0].checks.length}` : t("실습 {n}개", { n: r.result.file.lessons.length })}{" "}
                        <span className={`badge ${r.result.integrity}`}>{BADGE[r.result.integrity]}</span>
                      </>
                    ) : (
                      <span className="error">{r.result.error}</span>
                    )}
                  </li>
                )}
                {r.loaded.notes.map((n) => (
                  <li key={n} className="dim">
                    {cut(n, 200)}
                  </li>
                ))}
              </ul>
              {r.task && task ? (
                <p className="hint">
                  {task.onPhone ? t("과제는 폰 화면에서 합니다. 여기서 열면 회로만 열립니다.") : task.onFresh ? t("선생님이 이 과제를 고쳤습니다. 새로 시작하면 바뀐 회로와 코드를 받고, 하던 과제도 ‘내 것’에 남습니다. 이어서 하면 선생님이 쓴 말만 바뀝니다.") : task.started ? t("이미 시작한 과제입니다. 하던 곳부터 이어집니다.") : t("열면 ‘내 것’에 담깁니다. 하던 다른 회로는 그대로입니다.")}
                </p>
              ) : current.dirty ? (
                <p className="hint warn" data-testid="receive-warning">
                  {t("⚠ 열면 지금 프로젝트")} <b>{cut(current.name, 40)}</b>
                  {t("(부품 {parts}개, 와이어 {wires}개)가 이 링크의 회로로 바뀝니다. 남기려면 먼저", { parts: current.parts, wires: current.wires })}{" "}
                  <button className="small" onClick={onSaveCurrent}>
                    {t("지금 프로젝트를 파일로 저장")}
                  </button>
                  {t("하세요.")}
                </p>
              ) : (
                <p className="hint">{!task ? t("열면 지금 빈 보드가 이 링크의 회로로 바뀝니다.") : collect ? t("추가하면 ‘내 것’의 결과 모아 보기에 담깁니다. 열면 회로만 봅니다.") : t("열어 볼 수 있습니다. 남겨 두려면 ⋯ 메뉴에서 내 회로로 복사하세요.")}</p>
              )}
              <div className="share-row">
                {task?.onPhone && r.task && (
                  <button className="primary" onClick={task.onPhone}>
                    {t("📱 폰 화면에서 과제 열기")}
                  </button>
                )}
                <button className={(task?.onPhone && r.task) || (collect && task) ? "" : "primary"} onClick={onOpen}>
                  {r.task && task && !task.onPhone ? (task.started ? t("이어서 하기") : t("과제 시작")) : t("열기")}
                </button>
                {r.task && task?.onFresh && <button onClick={task.onFresh}>{t("새로 시작")}</button>}
                <button onClick={onCancel}>{t("취소")}</button>
                {collect && (
                  <button className={task ? "primary" : ""} onClick={onAddResult} title={t("회로는 열지 않고 결과만 선생님용 모아보기 표에 넣습니다")}>
                    {t("👩‍🏫 결과 모아보기에 추가")}
                  </button>
                )}
              </div>
              <p className="dim">{t("취소하면 아무것도 바뀌지 않습니다.")}</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

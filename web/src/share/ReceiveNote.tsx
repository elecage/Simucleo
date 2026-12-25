// Opening a link that is for a lesson someone made, or for a teacher's
// answer: what it is, and where it goes. Its strings are shown as text only.
import { itemTitle, type Course } from "./course";
import type { Lesson } from "../lessons/types";
import { t } from "../i18n";
import type { Reply } from "./reply";

function Box({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={title}>
      <div className="overlay-box share-box receive-box">
        <header><b>{title}</b></header>
        <div className="share-main">{children}</div>
      </div>
    </div>
  );
}

interface LessonProps {
  lesson: Lesson;
  /** To what is in "내 레슨" already. */
  is: "new" | "same" | "changed" | "older";
  /** What is checked has changed: what was done of it does not count any more. */
  afresh: boolean;
  /** Begun, and another circuit or code to start with than then: with those, from the start. */
  onAgain?(): void;
  onOpen(): void;
  onCancel(): void;
}

export function ReceiveLesson({ lesson, is, afresh, onAgain, onOpen, onCancel }: LessonProps) {
  return (
    <Box title={t("레슨 받기")}>
      <p data-testid="receive-lesson">📖 <b>{lesson.title}</b> · {t("{n}단계", { n: lesson.steps.length })}</p>
      <p className="share-text">{lesson.goal}</p>
      {lesson.pcOnly && <p className="hint warn">{t("이 레슨은 PC 화면에서 합니다.")}</p>}
      <p className="hint">
        {is === "same" ? t("이미 받은 레슨입니다. 하던 곳부터 이어집니다.")
        : is === "older" ? t("예전에 보낸 링크입니다. ‘내 레슨’에 더 새로운 레슨이 있어 바꾸지 않습니다.")
        : is === "new" ? t("‘내 레슨’에 담깁니다. 다른 회로와 실습은 그대로입니다.")
        : onAgain ? t("선생님이 이 레슨을 고쳤습니다. 처음에 받는 회로나 코드도 바뀌었습니다. 이어서 하면 설명과 확인할 것만 바뀝니다. 새 회로가 필요하면 새로 시작하세요.")
        : afresh ? t("선생님이 이 레슨을 고쳤습니다. 확인할 것이 바뀌어 다시 채점해야 합니다. 만들던 회로와 코드는 그대로 남습니다.")
        : t("선생님이 이 레슨을 고쳤습니다. 설명만 바뀌고, 하던 작업은 그대로 남습니다.")}
      </p>
      <div className="share-row">
        {onAgain && <button className="primary" onClick={onAgain}>{t("새로 시작")}</button>}
        <button className={onAgain ? undefined : "primary"} onClick={onOpen}>{is === "same" ? t("이어서 하기") : is === "older" ? t("가지고 있는 레슨 열기") : is === "new" ? t("내 레슨에 담고 열기") : onAgain ? t("이어서 하기") : t("고친 레슨 열기")}</button>
        <button onClick={onCancel}>{t("취소")}</button>
      </div>
    </Box>
  );
}

interface CourseProps {
  course: Course;
  bad: number;
  is: "new" | "same" | "changed" | "older";
  titleOf: (id: string) => string | undefined;
  /** On the PC screen: courses are done on the phone's. */
  onPhone?: () => void;
  onOpen?(): void;
  onCancel(): void;
}

export function ReceiveCourse({ course, bad, is, titleOf, onPhone, onOpen, onCancel }: CourseProps) {
  return (
    <Box title={t("수업 묶음 받기")}>
      <p data-testid="receive-course">🎒 <b>{course.title}</b> · {t("{n}개", { n: course.items.length })}</p>
      {course.note && <p className="share-text">{course.note}</p>}
      <ol className="share-text">{course.items.slice(0, 12).map((x, i) => <li key={i}>{itemTitle(x, titleOf)}</li>)}</ol>
      {bad > 0 && <p className="hint warn">{t("읽을 수 없는 항목 {n}개는 뺍니다.", { n: bad })}</p>}
      <p className="hint">
        {onPhone ? t("수업 묶음은 폰 화면에서 합니다. PC에서도 폰 화면을 열 수 있습니다.")
        : is === "same" ? t("이미 받은 수업 묶음입니다. 하던 곳부터 이어집니다.")
        : is === "older" ? t("예전에 보낸 링크입니다. 더 새로운 묶음을 이미 가지고 있어 바꾸지 않습니다.")
        : is === "changed" ? t("선생님이 이 수업 묶음을 고쳤습니다. 하던 작업은 그대로 남습니다. 레슨의 시작 회로가 바뀌었으면 그 레슨에서 ‘처음부터 다시 하기’를 누르세요. 과제의 회로나 코드가 바뀌었으면 과제를 열 때 새로 시작할지 묻습니다.")
        : t("‘내 것’에 담깁니다. 다른 회로와 실습은 그대로입니다.")}
      </p>
      <div className="share-row">
        {onPhone && <button className="primary" onClick={onPhone}>{t("폰 화면에서 열기")}</button>}
        {onOpen && <button className="primary" onClick={onOpen}>{is === "new" ? t("담고 열기") : is === "changed" ? t("고친 묶음 열기") : t("이어서 하기")}</button>}
        <button onClick={onCancel}>{t("취소")}</button>
      </div>
    </Box>
  );
}

interface ReplyProps {
  reply: Reply;
  /** Opens the work it is about, if that is here. */
  onOpen?(): void;
  onCancel(): void;
}

export function ReceiveReply({ reply, onOpen, onCancel }: ReplyProps) {
  return (
    <Box title={t("선생님의 답장")}>
      <p>
        <b>{reply.title}</b>
        {reply.student && ` · ${reply.student}`}
      </p>
      <p className="share-text reply-note" data-testid="receive-reply">{reply.text}</p>
      <p className="hint">{onOpen ? t("하던 작업을 열면 맨 위에 이 답장이 나옵니다. 고친 뒤 다시 보낼 수 있습니다.") : t("답장을 받을 과제나 실습이 이 브라우저에 없습니다. 그 과제를 하던 기기와 브라우저에서 여세요.")}</p>
      <div className="share-row">
        {onOpen && <button className="primary" onClick={onOpen}>{t("하던 작업 열기")}</button>}
        <button onClick={onCancel}>{t("닫기")}</button>
      </div>
    </Box>
  );
}

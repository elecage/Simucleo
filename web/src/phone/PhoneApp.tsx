// The phone screen: pick an example, see its whole circuit run, and operate
// it with a finger. The parts to operate are drawn again below, enlarged:
// fitted to a phone, a whole circuit's knobs and keys are too small to hit.
// A lesson opens the same way, with its steps, its wires to choose and its
// code. Same simulator, parts, examples and lessons as the desktop (../App).
import { workedPart } from "../lessons/stimuli";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Canvas } from "../editor/Canvas";
import { defaultProject, pinKey, toCircuit, type PinRef, type PlacedPart, type Project } from "../editor/model";
import { projectNets } from "../editor/nets";
import { fromBase64, idbDelete, idbGet, idbSet, idbUpdate, parse, toBase64, type FirmwareRef, type Loaded, serialize } from "../editor/project";
import { useCircuitHistory } from "../editor/history";
import { CODE_ELF, exampleFiles, isStale, lessonStarter, type CodeProject } from "../code/project";
import { useCodeSources } from "../code/sources";
import { t } from "../i18n";
import { LangSelect } from "../i18n/LangSelect";
import { inWordsHere, LESSONS, type LessonEntry } from "../lessons";
import { CircuitMenu } from "./CircuitMenu";
import { Challenges } from "./Challenges";
import { ConfirmButton } from "./ConfirmButton";
import { handOver } from "./handOver";
import { HistoryBox } from "./HistoryBox";
import { LessonPanel } from "../lessons/LessonPanel";
import { MINE_KEY, normalizeLesson, placeLesson, removeLesson, upsertLesson } from "../lessons/mine";
import { begin, lessonFingerprint, PROGRESS_KEY, startsOtherwise, type Progress, type ResultsFile } from "../lessons/progress";
import type { Lesson } from "../lessons/types";
import { parseLesson, validateLesson } from "../lessons/validate";
import { PART_BY_KIND } from "../parts";
import { nucleoSignal } from "../parts/nucleo";
import { PITCH, type VisualState } from "../parts/types";
import { PwaStatus, startPwa, UpdateBanner } from "../PwaUi";
import { ExampleGallery } from "../run/ExampleGallery";
import { exampleText, type Example } from "../run/examples";
import { drawingOf, pictureOf, saveProjectFile, slug } from "../run/ProjectMenu";
import { useExamples } from "../run/RunControls";
import { defaultScope, type ScopeSettings } from "../run/scopeSettings";
import { XmodemSend, type SendFile, type UploadedFile } from "../run/XmodemSend";
import { Console, Phone as BtPhone } from "../run/Terminals";
import { buildSchematic } from "../schematic/layout";
import { SchematicView } from "../schematic/SchematicView";
import { decodeShare, findFragment, type Received } from "../share/link";
import { isBackup } from "../share/backup";
import { BackupBox } from "../share/BackupBox";
import { courseFile, givenFor, isCourse, readCourse, settleCourse, type Course, type CourseItem } from "../share/course";
import { CourseMaker } from "./CourseMaker";
import { CoursePage } from "./CoursePage";
import { dropCourse, keepCourse, loadCourses, refreshed } from "./courses";
import { addSent, loadSent } from "./sentTasks";
import { ReceiveDialog } from "../share/ReceiveDialog";
import { ReceiveCourse, ReceiveLesson, ReceiveReply } from "../share/ReceiveNote";
import { got } from "../share/replies";
import type { Reply } from "../share/reply";
import { stateOf, type Task, type TaskGoal, type TaskWork } from "../share/task";
import { ShareDialog } from "../share/ShareDialog";
import { unlockAudio, useBuzzerAudio } from "../sim/audio";
import { partAction, partVisuals } from "../sim/partState";
import { formatRatio } from "../sim/perf";
import { usePerf, usePerfLite } from "../sim/perfStore";
import { useRunner, type Runner } from "../sim/useRunner";
import { wiredPinsOf } from "../cube/wiredPins";
import type { WiredPins } from "../cube/wiring";
import { elfKey } from "../upload/attach";
import { LessonList } from "./LessonList";
import { BOARD_PINS, lessonAsks, pinName } from "./lessons";
import { MineList } from "./MineList";
import { elfProblem } from "../run/elfCheck";
import { Back, unguard } from "./back";
import { NewProject } from "./NewProject";
import { enlargeable, operable, touchHints } from "./operable";
import { Settings } from "./Settings";
import { devicesOf, type Device } from "./snippets";
import { pinCheck } from "./pinCheck";
import { PhoneResults } from "./PhoneResults";
import { addResults, type Kept } from "./results";
import { draftGoals, draftKey, TaskMaker } from "./TaskMaker";
import { canBeFelt } from "./feel";
import { Plot, usePrinted } from "./Plot";
import { TAGS } from "../parts/rfidTags";
import { RealBoard } from "./real/RealBoard";
import { dropReal } from "./real/kept";
import { PartStates } from "./PartStates";
import { PhoneCheck } from "./PhoneCheck";
import { behindBy } from "./speed";
import { SpeedBox } from "./SpeedBox";
import { SIZES, setTextSize, useTextSize } from "./textSize";
import { SenseBox, SOURCE_OF, stopLabel, useSense } from "./SenseBox";
import { TiltBox, useTilt } from "./TiltBox";
import { canShake, useFeel } from "./useFeel";
import { TaskPanel } from "./TaskPanel";
import { switchView } from "./view";
import { useWiring, WiringPanel } from "./WiringPanel";
import { WirePicker } from "./WirePicker";
import { withPicks, without, type Ask, type Picks } from "./wires";
import { addState, changedElsewhere, dropStates, dropWork, listMine, loadWork, mark, MY, newId, saveWork, toWork, type Known, type State, type Work } from "./work";

const LessonMaker = lazy(() => import("./LessonMaker").then((m) => ({ default: m.LessonMaker })));
const CodePanel = lazy(() => import("../code/CodePanel"));
const Waveform = lazy(() => import("../run/kept").then((m) => ({ default: m.KeptWaveform })));
const Inside = lazy(() => import("./Inside"));
const SourceView = lazy(() => import("../run/kept").then((m) => ({ default: m.KeptSource })));

/** Smallest key or handle of an enlarged part (px); a touch between two goes to the nearer. */
const KEY_PX = 30;
const noop = () => {};
const onlyPin = (p: PinRef) => new Set([pinKey(p)]);
/** The address of what is open (`#ex=<name>`, `#lesson=<id>`, `#my=<id>`): a reload and the back button keep working. */
const EX = /^#(ex|lesson|my|course)=([A-Za-z0-9_-]+)$/;
const usable = (e: LessonEntry) => !e.errors.length && !e.lesson.pcOnly;
const KINDS = new Set(Object.keys(PART_BY_KIND));
/** The own circuit a lesson was made of. */
const circuitKey = (lesson: string) => `lesson-circuit:${lesson}`;
const bundled = (id: string) => LESSONS.some((e) => e.lesson.id === id);
/** "내 레슨" with what is wrong with each: shown in place of its goal. */
const checked = (lesson: Lesson): LessonEntry => ({
  lesson,
  errors: [...validateLesson(lesson, KINDS), ...(bundled(lesson.id) ? [t("id '{id}'가 기본 실습과 같습니다", { id: lesson.id })] : [])],
});
/** The part of a `Work` an own circuit begins with. */
type Start = Pick<Work, "elf" | "firmware" | "task">;

interface Tip {
  text: string;
  /** Needs an edit this screen does not have. */
  pc: boolean;
  /** Speaks of a view of the "보드 속" tab. */
  inside: boolean;
}

interface Opened {
  /** Tells one opened circuit from the next. */
  id: number;
  title: string;
  /** What to operate, from the example's texts. */
  tryIt: Tip[];
  /** Files the example sends over the console (XMODEM). */
  files?: SendFile[];
  /** The firmware never reads B1. */
  noB1?: boolean;
  /** The circuit, in a lesson without the wires asked for. */
  project: Project;
  notes: string[];
  lesson?: Lesson;
  asks: Ask[];
  picks: Picks;
  /** A lesson wired by hand: `project` has all its wires and none is asked for. */
  free: boolean;
  /** The code tab: the firmware is an example's, or the project has code. */
  code: boolean;
  /** No firmware until the code is built. */
  unbuilt: boolean;
  /** Firmware of its own (a file's, or put in by the user), kept with the work. */
  firmware?: FirmwareRef;
  /** The lesson wants the student's own ELF. */
  wantsElf?: boolean;
  /** What the work is kept under (work.ts); none: not kept. */
  saveAs?: string;
  /** Wires, code or part values were changed: worth keeping. */
  edited: boolean;
  /** Another's circuit of a lesson that has been worked on here: nothing of it is kept. */
  guest: boolean;
  /** Opened with kept work. */
  restored: boolean;
  /** The kept work as this tab knows it. */
  known: Known;
  /** Another tab has kept something else: this one keeps nothing until it is decided. */
  behind: boolean;
  /** The goals reached ("도전"). */
  done: string[];
  task?: TaskWork;
}

interface OpenOptions {
  ex?: Example;
  lesson?: Lesson;
  asks?: Ask[];
  picks?: Picks;
  free?: boolean;
  /** Firmware built from the project's code. */
  elf?: Uint8Array;
  saveAs?: string;
  guest?: boolean;
  restored?: boolean;
  /** What was kept when it was opened, used or not. */
  work?: Work;
  task?: TaskWork;
}

export function PhoneApp() {
  const runner = useRunner();
  const examples = useExamples();
  const [opened, setOpened] = useState<Opened | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [incoming, setIncoming] = useState<{ received?: Received; error?: string; started?: string; revised?: boolean; /** The address of the work a reply is about. */ about?: string; worked?: boolean; course?: "new" | "same" | "changed" | "older"; /** Chosen in a course: its page is behind. */ inCourse?: boolean } | null>(null);
  /** "결과 모아 보기" is open (behind a circuit opened from it). */
  const [results, setResults] = useState(false);
  /** "백업·옮기기", with the file that was opened. */
  const [backup, setBackup] = useState<{ file?: File } | null>(null);
  const { load, halt, unload, run, setWiring, ready, loadGen } = runner;

  /** Numbers what is opened: a slower load must not land on a newer one. */
  const gen = useRef(0);
  /** Run as soon as the firmware is in (the wiring went to the simulator before it). */
  const runWhenLoaded = useRef(false);

  // ------------------------------------------------ work kept on this phone
  const [listSeq, setListSeq] = useState(0);
  const latest = useRef({ opened, firmware: runner.firmware, bytes: runner.firmwareBytes });
  latest.current = { opened, firmware: runner.firmware, bytes: runner.firmwareBytes };
  const keep = useCallback(() => {
    const o = latest.current.opened;
    const work = o?.edited && !o.behind && workNow();
    if (!work) return;
    void saveWork(o.saveAs!, work, o.known).then((mine) => {
      if (!mine) setOpened((x) => (x?.id === o.id ? { ...x, behind: true } : x));
      else if (o.saveAs!.startsWith(MY)) setListSeq((n) => n + 1);
    });
    // Each build that works is one to go back to.
    const { built } = o.project.code ?? {};
    if (built && work.elf && built.key !== lastState.current && elfKey(work.elf) === built.key && !isStale(o.project.code!)) {
      lastState.current = built.key;
      void addState(o.saveAs!, work);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const lastState = useRef<string | null>(null);
  /** What there is to keep of what is open. */
  const workNow = () => {
    const { opened: o, firmware, bytes } = latest.current;
    if (!o?.saveAs) return null;
    return toWork(o.project, {
      ...(o.saveAs.startsWith(MY) ? { name: o.title, at: Date.now() } : {}),
      ...(o.firmware ? { firmware: o.firmware } : {}),
      picks: o.picks,
      ...(o.free ? { free: true } : {}),
      ...(firmware === CODE_ELF && bytes && o.project.code?.built ? { elf: bytes } : {}),
      ...(o.lesson ? { def: lessonFingerprint(o.lesson) } : {}),
      ...(o.done.length ? { done: o.done } : {}),
      ...(o.task ? { task: o.task } : {}),
    });
  };
  useEffect(() => {
    const timer = setTimeout(keep, 200);
    return () => clearTimeout(timer);
  }, [opened, runner.firmwareBytes, keep]);
  useEffect(() => {
    const hide = () => {
      if (document.hidden) return keep();
      // Looked at again: what another tab did meanwhile is told before anything is changed here.
      const o = latest.current.opened;
      if (o?.saveAs) void changedElsewhere(o.saveAs, o.known).then((yes) => yes && setOpened((x) => (x?.id === o.id ? { ...x, behind: true } : x)));
    };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, [keep]);

  const open = useCallback(
    async (l: Loaded, title: string, { ex, lesson, asks = [], picks = {}, free = false, elf, saveAs, guest = false, restored = false, work, task }: OpenOptions = {}) => {
      const mine = ++gen.current;
      keep();
      // The last program goes out now: it must not run on this circuit while its own is on the way.
      unload();
      setError(null);
      runWhenLoaded.current = false;
      const tips = ex ? exampleText(ex).tryIt.map((text, i) => ({ text, pc: !!ex.pcOnly?.includes(i), inside: !!ex.inside?.includes(i) })) : [];
      setOpened({
        id: mine,
        title,
        tryIt: [...tips.filter((x) => !x.pc), ...tips.filter((x) => x.pc)],
        files: ex?.files,
        noB1: ex?.b1 === false,
        project: l.project,
        notes: l.notes,
        lesson,
        asks,
        picks,
        free,
        code: !!l.project.code || !!l.firmware?.example || !!saveAs?.startsWith(MY),
        unbuilt: !elf && !l.firmware,
        firmware: saveAs?.startsWith(MY) || lesson?.firmware === "upload" ? l.firmware : undefined,
        wantsElf: lesson?.firmware === "upload",
        saveAs,
        edited: false,
        guest,
        restored,
        known: { mark: mark(work) },
        behind: false,
        done: work?.done ?? [],
        task,
      });
      lastState.current = null;
      if (elf) {
        runWhenLoaded.current = true;
        load(CODE_ELF, elf.slice().buffer as ArrayBuffer);
        return;
      }
      const fw = l.firmware;
      if (!fw) return;
      let bytes: ArrayBuffer | null = null;
      if (fw.data) bytes = fromBase64(fw.data).buffer as ArrayBuffer;
      else if (fw.example) {
        bytes = await fetch(`./examples/${fw.example}`).then((r) => (r.ok ? r.arrayBuffer() : null), () => null);
        if (mine !== gen.current) return;
      }
      if (!bytes) {
        setError(t("펌웨어를 받지 못했습니다. 인터넷 연결을 확인하고 다시 여세요."));
        return;
      }
      runWhenLoaded.current = true;
      load(fw.name, bytes, fw.example);
    },
    [load, unload, keep],
  );

  const openExample = useCallback(
    async (ex: Example) => {
      const mine = ++gen.current;
      keep();
      const { title } = exampleText(ex);
      const firmware = { name: ex.name, example: ex.file };
      const saveAs = `ex:${ex.name}`;
      const work = await loadWork(saveAs);
      if (mine !== gen.current) return;
      if (work) {
        const l = parse(work.project);
        return void open({ ...l, firmware }, title, { ex, saveAs, elf: l.project.code?.built ? work.elf : undefined, restored: true, work });
      }
      if (!ex.project) return void open({ project: defaultProject(), firmware, notes: [] }, title, { ex, saveAs });
      try {
        const r = await fetch(`./examples/${ex.project}`);
        if (!r.ok) throw new Error(String(r.status));
        const l = parse(await r.text());
        if (mine === gen.current) void open({ ...l, firmware: l.firmware ?? firmware }, title, { ex, saveAs });
      } catch {
        if (mine !== gen.current) return;
        history.replaceState(null, "", location.pathname + location.search);
        setOpened(null);
        setError(t("예제를 받지 못했습니다. 인터넷 연결을 확인하고 다시 고르세요."));
      }
    },
    [open, keep],
  );

  // ------------------------------------------------ the user's own circuits and lessons
  const openMine = useCallback(
    async (id: string, given?: Loaded & Start, kept?: Work) => {
      const mine = ++gen.current;
      keep();
      const saveAs = MY + id;
      const work = given ? kept : await loadWork(saveAs);
      if (mine !== gen.current) return;
      if (!given && !work) {
        void clearHash();
        setOpened(null);
        setError(t("이 폰에 없는 회로입니다."));
        return;
      }
      const l = given ?? { ...parse(work!.project), firmware: work!.firmware, name: work!.name };
      const elf = l.project.code?.built ? (given?.elf ?? work?.elf) : undefined;
      void open(l, l.name || t("(이름 없음)"), { saveAs, elf, work, task: given ? given.task : work?.task });
    },
    [open, keep],
  );
  /** A new circuit of the user's own, opened under its own address. */
  const addMine = async (l: Loaded & Start) => {
    const id = newId();
    const work = toWork(l.project, { picks: {}, name: l.name, at: Date.now(), elf: l.elf, firmware: l.firmware, task: l.task });
    await saveWork(MY + id, work, {});
    setListSeq((n) => n + 1);
    showList("mine");
    // (Not through the address: where nothing can be kept, there would be nothing to open.)
    await unguard();
    if (opened) history.replaceState(null, "", `#my=${id}`);
    else {
      cameFromList.current = true;
      history.pushState(null, "", `#my=${id}`);
    }
    void openMine(id, l, work);
  };
  /** The task of a link: from the start, or on with the circuit it was started in. */
  const startTask = async (r: Received, started?: string, inCourse?: boolean) => {
    if (!inCourse) await clearHash();
    setIncoming(null);
    if (!started) return addTask(r);
    if (!inCourse) showList("mine");
    // (Said once: what is given now is not asked about again.)
    await goOn(r.task!, started, stateOf(r.loaded.project));
  };
  const addTask = (r: Received) => addMine({ ...r.loaded, name: r.task!.title, task: { task: r.task!, startedAt: new Date().toISOString(), attempts: 0, given: stateOf(r.loaded.project) } });
  const goOn = async (task: Task, started: string, given?: string) => {
    // (The teacher may have put it in other words since.)
    const work = await loadWork(MY + started);
    if (work?.task) await saveWork(MY + started, { ...work, task: { ...work.task, task, ...(given ? { given } : {}) } }, { mark: mark(work) });
    void visit(`my=${started}`);
  };
  /** The circuit the task was started in. (More than once: the one that was given this.) */
  const begunAs = async (r: Received) => {
    const mine = (await listMine()).filter((c) => c.task?.id === r.task!.id);
    const same = mine.find((c) => c.task!.given === stateOf(r.loaded.project));
    return { started: (same ?? mine[0])?.id, revised: mine.length > 0 && !same };
  };
  const [myLessons, setMyLessons] = useState<LessonEntry[] | null>(null);
  const loadMyLessons = async () => {
    const all = await idbGet<unknown>(MINE_KEY);
    return (Array.isArray(all) ? all : []).map(normalizeLesson).filter((l): l is Lesson => l !== null);
  };
  useEffect(() => void loadMyLessons().then((all) => setMyLessons(all.map(checked))), []);
  // (Read again first: the PC screen in another tab may have changed them.)
  const changeMyLessons = async (f: (all: Lesson[]) => Lesson[]) => {
    const all = f(await loadMyLessons());
    await idbSet(MINE_KEY, all);
    mineNow.current = all.map(checked);
    setMyLessons(mineNow.current);
  };
  // (By reference: the listener of the address stays when a lesson is added.)
  const mineNow = useRef(myLessons);
  mineNow.current = myLessons;
  const lessonById = useCallback((id: string) => [...LESSONS, ...(mineNow.current ?? [])].find((e) => e.lesson.id === id && usable(e))?.lesson, []);
  // ---- a lesson being made, about an own circuit
  const [maker, setMaker] = useState<{ lesson: Lesson; circuit: Project | null; from?: string } | null>(null);
  /** What the maker sends, or a reply. */
  const [sending, setSending] = useState<{ made?: Lesson; reply?: Reply; course?: Course } | null>(null);
  /** The lesson being tried by its author. */
  const [trying, setTrying] = useState<{ lesson: string; circuit?: string } | null>(null);
  /** The author's finished circuit and code, graded as a student's would be. */
  const tryAnswer = async () => {
    const [o, now, answer] = [opened, workNow(), trying?.circuit && (await loadWork(MY + trying.circuit))];
    if (!o?.lesson || !answer) return;
    leave();
    if (now) await addState(o.saveAs!, now, true);
    const { project, elf, firmware } = answer;
    await saveWork(o.saveAs!, { project, elf, firmware, picks: {}, def: lessonFingerprint(o.lesson) }, { mark: mark(await loadWork(o.saveAs!)) });
    await reopen(o);
  };
  const makeLesson = async (circuit: string) => {
    keep();
    const work = opened?.saveAs === MY + circuit ? workNow() : await loadWork(MY + circuit);
    if (!work) return;
    // The one made of it before, if there is one.
    for (const { lesson } of mineNow.current ?? [])
      if ((await idbGet<string>(circuitKey(lesson.id))) === circuit) return void editLesson(lesson);
    const { project } = parse(work.project);
    const { lessonAbout } = await import("./LessonMaker");
    setMaker({ lesson: lessonAbout(`lesson-${newId()}`, work.name ?? "", project), circuit: project, from: circuit });
  };
  const editLesson = async (lesson: Lesson) => {
    const from = await idbGet<string>(circuitKey(lesson.id));
    const work = from && (await loadWork(MY + from));
    setMaker({ lesson: inWordsHere(lesson), circuit: work ? parse(work.project).project : null });
  };
  /** One of its own from a lesson, whoever made that. */
  const copyLesson = async (l: Lesson) => {
    const { track: _, ...rest } = l;
    const copy: Lesson = { ...rest, id: `lesson-${newId()}`, order: 200, title: t("{title} (복사)", { title: l.title }).slice(0, 60), changed: new Date().toISOString() };
    const from = await idbGet<string>(circuitKey(l.id));
    if (from) await idbSet(circuitKey(copy.id), from);
    await changeMyLessons((all) => upsertLesson(all, copy));
    showList("mine");
    await editLesson(copy);
  };
  // ---- lessons and tasks in an order
  const [courseId, setCourseId] = useState<string | null>(null);
  const [courseMaker, setCourseMaker] = useState<Course | null>(null);
  const openItem = async (x: CourseItem) => {
    if (!("task" in x)) return void visit(`lesson=${"made" in x ? x.made.id : x.lesson}`);
    const received: Received = { loaded: parse(JSON.stringify(x.project)), task: x.task, chars: 0 };
    const begun = await begunAs(received);
    // Another circuit or code is given by now: the student says which, as with a link.
    if (begun.revised) setIncoming({ received, ...begun, inCourse: true });
    else if (begun.started) await goOn(x.task, begun.started);
    else await addTask(received);
  };
  const takeCourse = async (c: Course, is: string) => {
    if (is === "new" || is === "changed") {
      const { course, lessons } = settleCourse(c, await loadMyLessons(), bundled);
      await changeMyLessons(() => lessons);
      await keepCourse({ course });
    }
    await clearHash();
    setIncoming(null);
    setListSeq((n) => n + 1);
    showList("mine");
    void visit(`course=${c.id}`);
  };
  const keepLesson = async (l: Lesson) => {
    if (maker?.from) await idbSet(circuitKey(l.id), maker.from);
    await changeMyLessons((all) => upsertLesson(all, l));
  };
  /** To a lesson of "내 레슨" by its address, or afresh where it is already. */
  const goToLesson = async (l: Lesson) => {
    await unguard();
    if (location.hash === `#lesson=${l.id}`) return void openLesson(l);
    if (!opened) cameFromList.current = true;
    location.hash = `lesson=${l.id}`;
  };
  const receiveCourse = async (received: Received) => {
    const { course } = received.course!;
    const old = (await loadCourses()).find((k) => k.course.id === course.id)?.course;
    setIncoming({ received, course: !old ? "new" : old.changed === course.changed ? "same" : old.changed > course.changed ? "older" : "changed" });
  };
  const openFile = async (file: File) => {
    setError(null);
    try {
      const text = await file.text();
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        throw new Error(t("프로젝트, 레슨, 수업 묶음, 백업 파일이 아니거나 파일이 잘렸습니다."));
      }
      if (isBackup(raw)) return setBackup({ file });
      if (isCourse(raw)) {
        const course = readCourse(raw, PART_BY_KIND);
        if (!course) throw new Error(t("수업 묶음을 읽지 못했습니다."));
        return void receiveCourse({ loaded: { project: NOTHING, notes: [] }, course, chars: 0 });
      }
      if (raw && typeof raw === "object" && "steps" in raw) {
        const { lesson, errors } = parseLesson(text, KINDS);
        if (!lesson) throw new Error(errors.join("; "));
        if (bundled(lesson.id)) throw new Error(t("id '{id}'가 기본 실습과 같습니다", { id: lesson.id }));
        // (An older one than there is goes over it only when that is said.)
        if (placeLesson(await loadMyLessons(), lesson, bundled).is === "older") return setIncoming({ received: { loaded: { project: NOTHING, notes: [] }, made: lesson, chars: 0 } });
        await changeMyLessons((all) => upsertLesson(all, lesson));
        return;
      }
      const l = parse(text);
      await addMine({ ...l, name: l.name || file.name.replace(/(\.simucleo)?\.json$/i, "") });
    } catch (e) {
      setError(t("'{file}'을(를) 열지 못했습니다: {error}", { file: file.name, error: (e as Error).message }));
    }
  };

  const openLesson = useCallback(
    async (lesson: Lesson, received?: Loaded) => {
      const mine = ++gen.current;
      keep();
      try {
        const { start, firmware: fw } = lesson;
        const file = lesson.finished ?? (typeof start === "object" && "example" in start ? start.example : null);
        let l: Loaded;
        if (file) {
          const r = await fetch(`./examples/${file}`);
          if (!r.ok) throw new Error(String(r.status));
          l = parse(await r.text());
        } else l = typeof start === "object" && "project" in start ? parse(JSON.stringify(start.project)) : { project: defaultProject(), notes: [] };
        const asks = lesson.finished ? lessonAsks(lesson, l.project) : [];
        l = { ...l, project: without(l.project, asks), firmware: fw && fw !== "upload" ? { name: fw.example.replace(/\.elf$/, ""), example: fw.example } : undefined };
        if (lesson.code) {
          const files = await lessonStarter(lesson.code, examples);
          if (!files) throw new Error(lesson.code.example);
          l.project = { ...l.project, code: { template: "hal", ...(lesson.code.main === undefined ? { base: lesson.code.example } : {}), files, active: files[0].path } };
        }
        const saveAs = `lesson:${lesson.id}`;
        const work = await loadWork(saveAs);
        if (mine !== gen.current) return;
        if (received) {
          // From a link: its parts, wires and code, if it is this circuit. What is kept on this phone stays.
          const { parts, wires, code } = received.project;
          if (parts.length !== l.project.parts.length || !l.project.parts.every((p) => parts.some((q) => q.id === p.id && q.kind === p.kind))) {
            return void open({ ...received, notes: [...received.notes, t("이 회로는 폰의 실습 회로와 달라 회로만 열었습니다. 실습은 목록에서 고르세요.")] }, received.name ?? lesson.title);
          }
          const done = (await idbGet<Progress>(PROGRESS_KEY))?.[lesson.id];
          if (mine !== gen.current) return;
          const guest = !!work || !!done?.completedAt || !!done?.attempts;
          const linked = Object.fromEntries(
            asks.flatMap(({ wire, board }) => {
              const w = wires.find((x) => x.id === wire.id);
              const end = w && [w.a, w.b].find((p) => p.part === board.part);
              const signal = end && nucleoSignal(end.pin);
              return signal ? [[wire.id, signal]] : [];
            }),
          );
          return void open(
            { ...l, project: { ...l.project, parts, code: code ?? l.project.code }, firmware: received.firmware ?? (code ? undefined : l.firmware) },
            lesson.title,
            { lesson, asks, picks: linked, saveAs: guest ? undefined : saveAs, guest, work },
          );
        }
        const ex = fw && fw !== "upload" ? examples.find((e) => e.file === fw.example) : undefined;
        const opts = { ex: ex && { ...ex, ko: undefined, en: undefined }, lesson, asks, saveAs, work };
        // Where wires are asked for, kept for the lesson as it was then; else the circuit is whole, and stays when the checks change.
        if (work && (!lesson.finished || work.def === lessonFingerprint(lesson))) {
          const w = parse(work.project);
          void open({ ...l, project: w.project, firmware: l.firmware ?? work.firmware }, lesson.title, { ...opts, ...(work.free ? { asks: [], free: true } : { picks: work.picks }), elf: w.project.code?.built ? work.elf : undefined, restored: true });
        } else void open(l, lesson.title, opts);
      } catch {
        if (mine !== gen.current) return;
        history.replaceState(null, "", location.pathname + location.search);
        setOpened(null);
        setError(t("실습을 받지 못했습니다. 인터넷 연결을 확인하고 다시 고르세요."));
      }
    },
    [open, keep, examples],
  );
  const again = async () => {
    const o = opened;
    if (!o?.saveAs) return;
    leave();
    await dropWork(o.saveAs);
    await reopen(o);
  };
  /** Nothing of the open one is kept any more. */
  const leave = () => {
    const o = latest.current.opened;
    latest.current = { ...latest.current, opened: null };
    setOpened((x) => (x && x.id === o?.id ? { ...x, edited: false } : x));
  };
  /** To an earlier state; the one that is left is among them from now on. */
  const goBackTo = async (s: State) => {
    const o = opened;
    const now = workNow();
    if (!o?.saveAs || !now) return;
    leave();
    await addState(o.saveAs, now, true);
    // (The name is the circuit's, not the state's.)
    await saveWork(o.saveAs, { ...s.work, name: now.name, at: now.at, done: now.done, task: now.task }, o.known);
    await reopen(o);
  };
  /** What is kept of it, afresh. */
  const reopen = async (o: Opened) => {
    if (o.saveAs!.startsWith(MY)) await openMine(o.saveAs!.slice(MY.length));
    else if (o.lesson) await openLesson(o.lesson);
    else {
      const ex = examples.find((e) => `ex:${e.name}` === o.saveAs);
      if (ex) await openExample(ex);
    }
  };

  // ------------------------------------------------ the address is the page
  const cameFromList = useRef(false);
  /** To another page of the phone's; "back" comes to where one was. (A stale entry for "back" would undo it.) */
  const visit = async (hash: string) => {
    await unguard();
    cameFromList.current = true;
    location.hash = hash;
  };
  const close = useCallback(() => {
    keep();
    ++gen.current;
    runWhenLoaded.current = false;
    halt();
    setOpened(null);
  }, [halt, keep]);
  useEffect(() => {
    if (!examples.length || !myLessons) return;
    const read = () => {
      const [, what, name] = EX.exec(location.hash) ?? [];
      setCourseId(what === "course" ? name : null);
      const ex = what === "ex" && examples.find((e) => e.name === name);
      const lesson = what === "lesson" && lessonById(name);
      if (ex) void openExample(ex);
      else if (lesson) void openLesson(lesson);
      else if (what === "my") void openMine(name);
      else if (what === "course") close();
      else if (!findFragment(location.hash)) close();
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [examples, !myLessons, lessonById, openExample, openLesson, openMine, close]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const read = () => {
      if (!findFragment(location.hash)) return;
      decodeShare(location.hash, PART_BY_KIND).then(
        async (received) => {
          const { reply, made } = received;
          if (received.course) return receiveCourse(received);
          if (reply) {
            const circuit = (await listMine()).find((c) => c.task?.id === reply.to && c.task.startedAt === reply.startedAt);
            const lesson = !circuit && (await idbGet<Progress>(PROGRESS_KEY))?.[reply.to]?.startedAt === reply.startedAt;
            if (circuit || lesson) await got.add(reply);
            return setIncoming({ received, about: circuit ? `my=${circuit.id}` : lesson ? `lesson=${reply.to}` : undefined });
          }
          if (made) return setIncoming({ received, worked: !!(await loadWork(`lesson:${placeLesson(await loadMyLessons(), made, bundled).lesson.id}`)) });
          setIncoming({ received, ...(received.task ? await begunAs(received) : {}) });
        },
        (e: Error) => setIncoming({ error: e.message }),
      );
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  const back = () => {
    if (cameFromList.current && location.hash) {
      cameFromList.current = false;
      history.back();
    } else {
      // (First the history: what shows up behind puts its own entry there.)
      void clearHash().then(close);
    }
  };

  const base = opened?.project;
  const { asks, picks } = opened ?? {};
  const wires = useMemo(() => base && asks && withPicks({ parts: [], wires: base.wires }, asks, picks!, BOARD_PINS).wires, [base?.wires, asks, picks]); // eslint-disable-line react-hooks/exhaustive-deps
  const project = useMemo(() => base && wires && { ...base, wires }, [base, wires]);
  const parts = base?.parts;
  useEffect(() => {
    // (Not when only the code changed.)
    if (ready && parts && wires) setWiring(toCircuit({ parts, wires }));
  }, [ready, parts, wires, setWiring]);
  // (After the wiring: both can fall to the same render.)
  useEffect(() => {
    if (loadGen === 0 || !runWhenLoaded.current) return;
    runWhenLoaded.current = false;
    run();
  }, [loadGen, run]);

  const [list, setList] = useState<"examples" | "lessons" | "mine">(() => {
    const kept = sessionStorage.getItem(LIST_KEY);
    return kept === "mine" || location.hash.startsWith("#my=") ? "mine" : kept === "lessons" || location.hash.startsWith("#lesson=") ? "lessons" : "examples";
  });
  const showList = (l: typeof list) => {
    setList(l);
    sessionStorage.setItem(LIST_KEY, l);
  };
  /** The name a new project goes by, while it is being made. */
  const [making, setMaking] = useState<string | null>(null);
  const startNew = async () => {
    const taken = new Set((await listMine()).map((c) => c.name));
    let n = 1;
    while (taken.has(t("내 프로젝트 {n}", { n }))) n++;
    setMaking(t("내 프로젝트 {n}", { n }));
  };
  const brand = (
    <div className="mobile-top">
      <span className="mobile-brand">
        <b>Simucleo</b>
        <LangSelect />
        <button onClick={() => switchView("pc")}>{t("PC 화면")}</button>
      </span>
      <div className="segmented" role="group" aria-label={t("목록")}>
        <button className={list === "examples" ? "on" : ""} aria-pressed={list === "examples"} onClick={() => showList("examples")}>{t("예제")}</button>
        <button className={list === "lessons" ? "on" : ""} aria-pressed={list === "lessons"} onClick={() => showList("lessons")}>{t("실습")}</button>
        <button className={list === "mine" ? "on" : ""} aria-pressed={list === "mine"} onClick={() => showList("mine")}>{t("내 것")}</button>
      </div>
      <button className="new-button" onClick={() => void startNew()}>{t("＋ 새 프로젝트 만들기")}</button>
    </div>
  );

  const lite = usePerfLite();
  const size = useTextSize();
  useEffect(() => {
    document.documentElement.style.setProperty("--text-size", String(size));
    return () => void document.documentElement.style.removeProperty("--text-size");
  }, [size]);
  const [checking, setChecking] = useState(false);

  return (
    <div className={`mobile${lite ? " perf-lite" : ""}${size > 1 ? " large" : ""}`}>
      <div className="mobile-list" inert={opened !== null || courseId !== null}>
        {list === "lessons" ? (
          <div className="gallery-page">
            <div className="gallery" role="main" aria-label={t("실습")}>
              <header>{brand}</header>
              <LessonList
                seq={opened}
                onPick={(l) => {
                  void visit(`lesson=${l.id}`);
                }}
              />
            </div>
          </div>
        ) : list === "mine" ? (
          <div className="gallery-page">
            <div className="gallery" role="main" aria-label={t("내 것")}>
              <header>{brand}</header>
              <MineList
                seq={listSeq}
                lessons={myLessons ?? []}
                onFile={(f) => void openFile(f)}
                onResults={() => setResults(true)}
                onBackup={() => setBackup({})}
                onPick={(id) => {
                  void visit(`my=${id}`);
                }}
                onLesson={(l) => {
                  void visit(`lesson=${l.id}`);
                }}
                onMakeLesson={(id) => void makeLesson(id)}
                onEditLesson={(l) => void editLesson(l)}
                onCopyLesson={(l) => void copyLesson(l)}
                onCourse={(id) => {
                  void visit(`course=${id}`);
                }}
                onMakeCourse={() => setCourseMaker({ id: `course-${newId()}`, title: "", note: "", items: [], changed: new Date().toISOString() })}
                onRemoveLesson={(id) => {
                  void idbDelete(circuitKey(id));
                  void dropWork(`lesson:${id}`);
                  void dropStates(`lesson:${id}`);
                  void dropReal(`lesson:${id}`);
                  void changeMyLessons((all) => removeLesson(all, id));
                }}
              />
            </div>
          </div>
        ) : <ExampleGallery
          examples={examples}
          onPick={(file) => {
            const ex = examples.find((e) => e.file === file);
            if (!ex) return;
            void visit(`ex=${ex.name}`);
          }}
          onClose={noop}
          page={brand}
        />}
        <footer className="mobile-foot">
          <div className="segmented text-size" role="group" aria-label={t("글자 크기")}>
            {SIZES.map((s, i) => (
              <button key={s} className={s === size ? "on" : ""} aria-pressed={s === size} aria-label={[t("글자 보통"), t("글자 크게"), t("글자 아주 크게")][i]} onClick={() => setTextSize(s)}>
                <span style={{ fontSize: 13 + 4 * i }}>{t("가")}</span>
              </button>
            ))}
          </div>
          <button onClick={() => setChecking(true)}>{t("📋 이 폰 점검하기")}</button>
          <Offline />
        </footer>
        {error && !opened && <p className="mobile-error" role="alert">{error}</p>}
      </div>
      {courseId && !opened && (
        <CoursePage
          key={`${courseId}-${listSeq}`}
          id={courseId}
          lessonById={lessonById}
          onPick={(x) => void openItem(x)}
          onEdit={({ course }) => void loadSent().then((sent) => setCourseMaker(refreshed(course, (mineNow.current ?? []).map((e) => e.lesson), sent)))}
          onDelete={() => void dropCourse(courseId).then(() => {
            setListSeq((n) => n + 1);
            back();
          })}
          onClose={back}
        />
      )}
      {courseMaker && (
        <CourseMaker
          key={courseMaker.id}
          course={courseMaker}
          bundled={LESSONS.filter((e) => usable(e) && !e.lesson.pcOnly).map((e) => e.lesson)}
          mine={(myLessons ?? []).filter(usable).map((e) => e.lesson)}
          onChange={(course) => void keepCourse({ course, own: true })}
          onSend={(course) => {
            // (With what was brought up to date as it was opened.)
            void keepCourse({ course, own: true });
            setSending({ course });
          }}
          onClose={() => {
            setCourseMaker(null);
            setListSeq((n) => n + 1);
          }}
        />
      )}
      {opened && project && (
        <Bench
          // A fresh screen (tab, tip, view) for each project.
          key={opened.id}
          runner={runner}
          opened={opened}
          project={project}
          examples={examples}
          error={runner.loadError ? t("로드 실패: {error}", { error: runner.loadError }) : error}
          // Only this one's: a control let go as the screen closes must not write to the next.
          setProject={(f, edit) => setOpened((o) => (o?.id === opened.id ? { ...o, project: f(o.project), edited: o.edited || !!edit } : o))}
          setPicks={(f) => setOpened((o) => (o?.id === opened.id ? { ...o, picks: f(o.picks), edited: true } : o))}
          onFree={() => setOpened((o) => (o?.id === opened.id ? { ...o, project: { ...o.project, wires: project.wires }, asks: [], picks: {}, free: true, edited: true } : o))}
          onAgain={again}
          onOwn={() => {
            if (opened.lesson) location.hash = `lesson=${opened.lesson.id}`;
          }}
          onBack={back}
          onState={(s) => void goBackTo(s)}
          onReload={async () => {
            leave();
            await reopen(opened);
          }}
          onKeepThis={async () => {
            // Over what the other tab kept, which stays among the earlier states.
            const other = await loadWork(opened.saveAs!);
            if (other) await addState(opened.saveAs!, other, true);
            setOpened((o) => (o?.id === opened.id ? { ...o, known: { mark: mark(other) }, behind: false, edited: true } : o));
          }}
          onDone={(id) => setOpened((o) => (o?.id === opened.id && !o.done.includes(id) ? { ...o, done: [...o.done, id], edited: true } : o))}
          onReached={(id, yes) => setOpened((o) => (o?.id === opened.id && o.task && (yes || o.done.includes(id)) ? { ...o, task: { ...o.task, reached: { ...o.task.reached, [id]: yes ? stateOf(project) : "" } }, edited: true } : o))}
          onTry={() => setOpened((o) => (o?.id === opened.id && o.task ? { ...o, task: { ...o.task, attempts: o.task.attempts + 1 }, edited: true } : o))}
          onRename={(title) => setOpened((o) => (o?.id === opened.id ? { ...o, title, edited: true } : o))}
          onCopy={(l) => void addMine(l)}
          onLesson={() => void (opened.lesson ? editLesson(opened.lesson) : makeLesson(opened.saveAs!.slice(MY.length)))}
          onCopyLesson={opened.lesson && bundled(opened.lesson.id) ? () => void copyLesson(opened.lesson!) : undefined}
          trying={!!opened.lesson && trying?.lesson === opened.lesson.id}
          onAnswer={trying?.circuit && !opened.lesson?.finished ? tryAnswer : undefined}
          onDelete={() => {
            const id = opened.saveAs!;
            latest.current = { ...latest.current, opened: null };
            void dropStates(id);
            void dropReal(id);
            void idbDelete(draftKey(id));
            void dropWork(id).then(() => setListSeq((n) => n + 1));
            setOpened(null);
            back();
          }}
          onElf={async (file) => {
            const bytes = await file.arrayBuffer();
            // What runs now stays unless this can take its place.
            const wrong = elfProblem(new Uint8Array(bytes));
            if (wrong)
              return setError(
                wrong === "not-elf" ? t("{file|은/는} ELF 파일이 아닙니다. 넣지 않았습니다.", { file: file.name })
                : wrong === "not-arm" ? t("{file|은/는} 이 보드(ARM Cortex-M)의 프로그램이 아닙니다. 넣지 않았습니다.", { file: file.name })
                : t("{file|은/는} 잘렸거나 프로그램이 없습니다. 넣지 않았습니다.", { file: file.name }),
              );
            setError(null);
            const firmware = { name: file.name.replace(/\.(elf|axf|out)$/i, ""), data: toBase64(new Uint8Array(bytes)) };
            setOpened((o) => (o?.id === opened.id ? { ...o, firmware, unbuilt: false, edited: true } : o));
            runWhenLoaded.current = true;
            load(firmware.name, bytes);
          }}
        />
      )}
      {checking && !opened && <PhoneCheck onClose={() => setChecking(false)} />}
      {making !== null && (
        <NewProject
          name={making}
          onClose={() => setMaking(null)}
          onMake={(project, name) => {
            setMaking(null);
            void addMine({ project, name, notes: [] });
          }}
        />
      )}
      {incoming?.inCourse && <Back to={() => setIncoming(null)} />}
      {backup && <Back to={() => setBackup(null)} />}
      {backup && (
        <BackupBox
          file={backup.file}
          onBack={() => {
            setListSeq((n) => n + 1);
            void changeMyLessons((all) => all);
          }}
          onClose={() => setBackup(null)}
        />
      )}
      {results && !opened && !incoming && (
        <PhoneResults
          onClose={() => setResults(false)}
          onReply={(reply) => setSending({ reply })}
          onOpen={(link, student) =>
            void unguard()
              .then(() => decodeShare(link, PART_BY_KIND))
              .then((r) => open(r.loaded, `${student} · ${r.loaded.name ?? t("프로젝트")}`), (e: Error) => setError(e.message))
          }
        />
      )}
      {maker && (
        <Suspense fallback={null}>
          <LessonMaker
            key={maker.lesson.id}
            lesson={maker.lesson}
            circuit={maker.circuit}
            onChange={(l) => void keepLesson(l)}
            onTry={async (l) => {
              await keepLesson(l);
              const circuit = await idbGet<string>(circuitKey(l.id));
              setTrying({ lesson: l.id, circuit: circuit && (await loadWork(MY + circuit)) ? circuit : undefined });
              setMaker(null);
              await goToLesson(l);
            }}
            onSend={(made) => setSending({ made })}
            onFile={(l) => void handOver(`${l.id}.json`, new Blob([JSON.stringify(l, null, 2)], { type: "application/json" }))}
            onClose={(l) => {
              setMaker(null);
              // What is open behind it is as it was before.
              if (opened?.lesson?.id === l.id && l !== opened.lesson) void keepLesson(l).then(() => openLesson(l));
            }}
          />
        </Suspense>
      )}
      {sending && <Back to={() => setSending(null)} />}
      {sending && <ShareDialog {...sending} project={NOTHING} name={sending.course?.title ?? sending.made?.title ?? t("선생님의 답장")} onSaveFile={sending.course && (() => void handOver(`${slug(sending.course!.title)}.course.json`, new Blob([courseFile(sending.course!)], { type: "application/json" })))} onClose={() => setSending(null)} />}
      <UpdateBanner running={runner.running} />
      {incoming?.received?.reply && (
        <ReceiveReply
          reply={incoming.received.reply}
          onOpen={incoming.about ? async () => {
            await clearHash();
            setIncoming(null);
            showList("mine");
            void visit(incoming.about!);
          } : undefined}
          onCancel={() => {
            void clearHash();
            setIncoming(null);
          }}
        />
      )}
      {incoming?.received?.made && myLessons && (() => {
        const { lesson, is } = placeLesson(myLessons.map((e) => e.lesson), incoming.received.made, bundled);
        const old = myLessons.find((e) => e.lesson.id === lesson.id)?.lesson;
        return (
          <ReceiveLesson
            lesson={lesson}
            is={is}
            afresh={!!incoming.worked && !!old && lessonFingerprint(old) !== lessonFingerprint(lesson)}
            onAgain={is === "changed" && incoming.worked && startsOtherwise(old!, lesson) ? async () => {
              const kept = await loadWork(`lesson:${lesson.id}`);
              if (kept) await addState(`lesson:${lesson.id}`, kept, true);
              await dropWork(`lesson:${lesson.id}`);
              await idbUpdate<Progress>(PROGRESS_KEY, (all: Progress = {}) => ({ ...all, [lesson.id]: begin(lesson, all[lesson.id]) }));
              await changeMyLessons((all) => upsertLesson(all, lesson));
              await clearHash();
              setIncoming(null);
              showList("mine");
              void visit(`lesson=${lesson.id}`);
            } : undefined}
            onOpen={async () => {
              if (is === "new" || is === "changed") await changeMyLessons((all) => upsertLesson(all, lesson));
              await clearHash();
              setIncoming(null);
              showList("mine");
              if (lesson.pcOnly) return close();
              void visit(`lesson=${lesson.id}`);
            }}
            onCancel={() => {
              void clearHash();
              setIncoming(null);
            }}
          />
        );
      })()}
      {incoming?.received?.course && myLessons && (
        <ReceiveCourse
          {...incoming.received.course}
          is={incoming.course!}
          titleOf={(id) => lessonById(id)?.title}
          onOpen={() => void takeCourse(incoming.received!.course!.course, incoming.course!)}
          onCancel={() => {
            void clearHash();
            setIncoming(null);
          }}
        />
      )}
      {incoming && !incoming.received?.reply && !incoming.received?.made && !incoming.received?.course && (
        <ReceiveDialog
          incoming={incoming}
          current={{ name: "", parts: 0, wires: 0, dirty: false }}
          lessonTitle={(incoming.received?.lesson && lessonById(incoming.received.lesson)?.title) || null}
          task={{ started: !!incoming.started, inCourse: incoming.inCourse, onFresh: incoming.revised ? () => void startTask(incoming.received!, undefined, incoming.inCourse) : undefined }}
          onAddResult={async () => {
            const { result } = incoming.received!;
            const link = findFragment(location.hash) ?? undefined;
            await addResults([{ link, result: result as Kept["result"] }]);
            await clearHash();
            showList("mine");
            close();
            setIncoming(null);
            setResults(true);
          }}
          onOpen={async () => {
            const r = incoming.received;
            if (r?.task) return void startTask(r, incoming.started, incoming.inCourse);
            await clearHash();
            setIncoming(null);
            const lesson = r?.lesson && lessonById(r.lesson);
            if (r && lesson) void openLesson(lesson, r.loaded);
            else if (r) void open(r.loaded, r.loaded.name ?? t("프로젝트"));
          }}
          onCancel={() => {
            if (!incoming.inCourse) void clearHash();
            setIncoming(null);
          }}
          onSaveCurrent={noop}
        />
      )}
    </div>
  );
}

/**
 * Keeping the app for offline use downloads every example (tens of MB), so
 * here it waits for a tap; a phone that did it before goes on by itself.
 */
function Offline() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    void navigator.serviceWorker.getRegistration().then((r) => {
      if (!r) return;
      startPwa();
      setOn(true);
    }, noop);
  }, []);
  if (on) return <PwaStatus />;
  return (
    <button
      onClick={() => {
        startPwa();
        setOn(true);
      }}
    >
      {t("⬇ 인터넷 없이 쓰기 (모든 예제 받기, 와이파이 권장)")}
    </button>
  );
}

const clearHash = async () => {
  await unguard();
  history.replaceState(null, "", location.pathname + location.search);
};
const NOTHING = defaultProject();
const LIST_KEY = "phone.list";
type Tab = "goals" | "lesson" | "wires" | "edit" | "operate" | "console" | "code" | "wave" | "debug" | "inside" | `bt:${string}`;

interface BenchProps {
  runner: Runner;
  opened: Opened;
  /** The whole circuit, with the wires chosen so far. */
  project: Project;
  examples: Example[];
  error: string | null;
  /** `edit`: the student's own work, to be kept. */
  setProject: (f: (p: Project) => Project, edit?: boolean) => void;
  setPicks: (f: (p: Picks) => Picks) => void;
  /** From choosing pins for the wires asked for to wiring by hand. */
  onFree: () => void;
  /** Drop the kept work and open it as it was at first. */
  onAgain: () => Promise<void>;
  /** From a received circuit of a lesson to the student's own. */
  onOwn: () => void;
  onBack: () => void;
  /** Back to an earlier state. */
  onState: (s: State) => void;
  /** Another tab kept something else: open that, or keep this one. */
  onReload: () => Promise<void>;
  onKeepThis: () => Promise<void>;
  /** A goal is reached. */
  onDone: (id: string) => void;
  /** …with the circuit and code of now, or not with them. */
  onReached: (id: string, yes: boolean) => void;
  /** A goal of a task is tried. */
  onTry: () => void;
  onRename: (title: string) => void;
  /** Keep the circuit as it is now as the user's own. */
  onCopy: (l: Loaded & Start) => void;
  onDelete: () => void;
  /** Make a lesson of the circuit, or change the one that is open. */
  onLesson: () => void;
  onCopyLesson?: () => void;
  /** Its author tries the lesson. */
  trying: boolean;
  /** …with the finished circuit and code. */
  onAnswer?: () => Promise<void>;
  onElf: (f: File) => void;
}

/** An open circuit: the whole of it on top, what to operate below (beside it when held sideways). */
function Bench({ runner, opened, project, examples, error, setProject, setPicks, onFree, onAgain, onOwn, onBack, onState, onReload, onKeepThis, onDone, onReached, onTry, onRename, onCopy, onDelete, onLesson, onCopyLesson, trying, onAnswer, onElf }: BenchProps) {
  const { tryIt, lesson, asks, picks } = opened;
  const own = !!opened.saveAs?.startsWith(MY);
  const [tab, setTab] = useState<Tab>(lesson ? "lesson" : opened.task ? "goals" : own && project.parts.length <= 2 && !project.wires.length && !project.code && opened.unbuilt ? "edit" : opened.unbuilt && opened.code ? "code" : "operate");
  /** Loaded when first looked at, then kept: a build and the cursor survive another tab. */
  const [seen, setSeen] = useState<ReadonlySet<Tab>>(() => new Set([tab]));
  const [typing, setTyping] = useState(false);
  const [wire, setWire] = useState<string | null>(() => asks.find((a) => !picks[a.wire.id])?.wire.id ?? null);
  const [said, setSaid] = useState(false);
  const [menu, setMenu] = useState(false);
  const [real, setReal] = useState(false);
  const [past, setPast] = useState(false);
  /** "과제로 내기" is open. */
  const [asking, setAsking] = useState(false);
  /** The goals made for its task, and the one to try. */
  const [ownGoals, setOwnGoals] = useState<{ list: TaskGoal[]; first?: string }>({ list: [] });
  useEffect(() => {
    if (own && !opened.task) void draftGoals(opened.saveAs!).then((list) => setOwnGoals({ list }));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  /** The circuit is shown as its schematic (but wired on the breadboard). */
  const [drawn, setDrawn] = useState(false);
  const schematicOn = drawn && !["wires", "wave", "inside"].includes(tab);
  /** The share dialog; with `result`: "선생님께 보내기". */
  const [sharing, setSharing] = useState<{ result?: ResultsFile; lesson: { id: string; title: string } | null; task?: Task; project?: Project } | null>(null);
  const [folded, setFolded] = useState(false);
  const [dark, setDark] = useState(false);
  const [sound, setSound] = useState(false);
  const [fitKey, setFitKey] = useState(1);
  const [uploaded, setUploaded] = useState<UploadedFile[]>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  /** The big button held down: its part is marked in the circuit. */
  const [held, setHeld] = useState<string | null>(null);
  const perf = usePerf();
  const { ratio } = perf;
  /** The speed, and the check of the phone, are open. */
  const [speeding, setSpeeding] = useState<"speed" | "check" | null>(null);

  const board = project.parts.find((p) => p.kind === "nucleo-f401re");
  const visuals = useMemo(() => partVisuals(runner.frame, board?.id), [runner.frame, board?.id]);
  useBuzzerAudio(visuals, project.parts, sound && runner.running);
  const { press, reset, rotate, running, pause, run } = runner;
  const onAction = useMemo(() => partAction({ press, reset, rotate }), [press, reset, rotate]);
  const onPropChange = (id: string, key: string, value: number) =>
    setProject((p) => ({ ...p, parts: p.parts.map((q) => (q.id === id ? { ...q, props: { ...q.props, [key]: value } } : q)) }));

  /** Several values of a part at once, as the phone's own sensors give them. */
  const moveByPhone = (id: string, props: Record<string, number>) =>
    setProject((p) => ({ ...p, parts: p.parts.map((q) => (q.id === id ? { ...q, props: { ...q.props, ...props } } : q)) }));

  const tilt = useTilt(moveByPhone);
  const senses = { mic: useSense("mic", moveByPhone), camera: useSense("camera", moveByPhone) };
  /** The phone's own sensors that are on: each can be stopped from every tab. */
  const following = [
    { ...tilt, label: t("■ 폰 기울이기 멈추기") },
    { ...senses.mic, label: stopLabel("mic") },
    { ...senses.camera, label: stopLabel("camera") },
  ].filter((x) => x.on);
  // (The part was taken out of the circuit.)
  const gone = following.filter((x) => !project.parts.some((p) => p.id === x.on));
  useEffect(() => {
    for (const x of gone) x.stop();
  }, [gone.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const [shaking, setShaking] = useState(false);
  const felt = canShake && canBeFelt(project.parts);
  // (Not while it listens: the microphone would hear the phone shake.)
  useFeel(visuals, project.parts, shaking && felt && runner.running && !senses.mic.on);
  /** Being graded: what the checks set must stay as set, so the phone's sensors are let go of. */
  const [judging, setJudging] = useState(false);
  const [letGo, setLetGo] = useState(false);
  const active = [tilt, senses.mic, senses.camera].filter((x) => x.on || ("waiting" in x && x.waiting));
  useEffect(() => {
    if (!judging) return setLetGo(false);
    if (active.length) setLetGo(true);
    for (const x of active) x.stop();
  }, [judging, active.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const printed = usePrinted(runner);
  const [drawing, setDrawing] = useState(false);

  const setPartProp = (id: string, key: string, value: string) =>
    setProject((p) => ({ ...p, parts: p.parts.map((q) => (q.id === id ? { ...q, props: { ...q.props, [key]: value } } : q)) }), true);
  const onCode = useCallback((code: CodeProject | undefined, untouched?: boolean) => setProjectRef.current((p) => ({ ...p, code }), !untouched), []);
  const setProjectRef = useRef(setProject);
  setProjectRef.current = setProject;
  const editProject = useCallback((f: (p: Project) => Project) => setProjectRef.current(f, true), []);
  const onScope = useCallback((scope: ScopeSettings) => setProjectRef.current((p) => ({ ...p, scope })), []);
  const { clearHistory, ...history } = useCircuitHistory(opened.project, editProject);
  const editing = tab === "edit" && !folded;
  const { codeSources } = useCodeSources(project.code, runner.firmwareBytes);
  const wiredKey = project.wires.flatMap((w) => [w.a, w.b]).map((e) => (e.part === board?.id && nucleoSignal(e.pin)) || "").join();
  const scopePhone = useMemo(() => ({ wired: wiredKey.split(",").filter(Boolean) }), [wiredKey]);
  // What the view starts from; it keeps its settings itself from then on.
  const scopeStart = useMemo(() => project.scope ?? wiredScope(scopePhone.wired), [seen.has("wave")]); // eslint-disable-line react-hooks/exhaustive-deps
  const scopeParts = useMemo(() => project.parts.map(({ id, kind }) => ({ id, kind })), [project.parts.map((p) => p.id).join()]); // eslint-disable-line react-hooks/exhaustive-deps
  // The lesson's checks, the schematic and the configuration tool look at the nets (only for them: it is work for every turn of a knob).
  // A wire moved in the wiring tab: the code may still name the old pin.
  const mainText = tab === "edit" && project.code?.files.length === 1 ? project.code.files[0].text : "";
  const moved = /"kit\.h"/.test(mainText);
  const wantsNets = !!lesson || schematicOn || seen.has("code") || seen.has("goals") || asking || moved || real;
  const netlist = useMemo(
    () => ({ nets: wantsNets ? projectNets({ parts: project.parts, wires: project.wires }).map((pins) => ({ pins })) : [] }),
    [wantsNets, project.parts, project.wires],
  );
  const drawnOrder = useRef<string[]>([]);
  const schematic = useMemo(() => {
    if (!schematicOn) return null;
    const s = buildSchematic(project, netlist, { order: drawnOrder.current });
    drawnOrder.current = s.symbols.filter((x) => x.shape !== "mcu").map((x) => x.part);
    return s;
  }, [schematicOn, project, netlist]);
  const terminal = useCallback((r: PinRef) => schematic?.symbols.find((s) => s.part === r.part)?.pins.find((p) => p.ids.includes(r.pin))?.ids ?? [r.pin], [schematic]);
  const wiring = useWiring(project, editProject, schematicOn ? terminal : undefined);
  const wiredPins = useMemo(() => (seen.has("code") || seen.has("goals") || asking || moved || real ? wiredPinsOf(project.parts, netlist.nets) : undefined), [seen, asking, moved, real, project.parts, netlist]);
  const devices = useDevices(wiredPins);
  const apart = useMemo(() => (mainText && devices.length ? pinCheck(mainText, devices).find((i) => i.fix) : undefined), [mainText, devices]);
  const onSetProp = (kind: string, prop: string, value: number | string, part?: string) =>
    setProject((p) => {
      const id = workedPart(p.parts, kind, part)?.id;
      return id ? { ...p, parts: p.parts.map((q) => (q.id === id ? { ...q, props: { ...q.props, [prop]: value } } : q)) } : p;
    });
  const asked = asks.find((a) => a.wire.id === wire);
  const wireMark = useMemo(() => (tab === "wires" && asked ? new Set([pinKey(asked.to)]) : undefined), [tab, asked]);
  const show = (id: Tab) => {
    setTab(id);
    setFolded(false);
    setSeen((s) => (s.has(id) ? s : new Set([...s, id])));
  };

  const hold = (id: string, target: string) => (down: boolean) => {
    press(target, down);
    setHeld(down ? id : null);
  };

  // A phone in the pocket: stop, and go on when it is looked at again.
  const resume = useRef(false);
  useEffect(() => {
    const change = () => {
      if (document.hidden) {
        resume.current = running;
        if (running) pause();
      } else if (resume.current) {
        resume.current = false;
        run();
      }
    };
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, [running, pause, run]);

  const found = operable(project.parts, PART_BY_KIND);
  const { buttons } = found;
  const panels = [...found.panels, ...found.screens];
  // Any other part tapped in the circuit joins them while it is shown.
  const tapped = project.parts.find((p) => p.id === chosen);
  if (tapped && !panels.includes(tapped)) panels.push(tapped);
  const panel = tapped ?? panels[0];
  /** What is worth a try with this phone in the hand, and on which part. */
  const withPhone: Tip[] = (
    [
      [(k: string) => k === "mpu6050", t("‘폰을 기울여 움직이기’를 누르고 폰을 기울여 보세요.")],
      [(k: string) => SOURCE_OF[k] === "mic", t("‘폰의 마이크로 듣기’를 누르고 손뼉을 쳐 보세요.")],
      [(k: string) => SOURCE_OF[k] === "camera", t("‘폰의 카메라로 밝기 재기’를 누르고 카메라를 가려 보세요.")],
    ] as const
  ).flatMap(([follows, say]) => {
    const part = project.parts.find((p) => follows(p.kind));
    if (!part) return [];
    const there = tab === "operate" && panel && follows(panel.kind);
    return [{ text: there ? say : t("‘조작’ 탭에서 {part|을/를} 고르세요. {then}", { part: PART_BY_KIND[part.kind].name, then: say }), pc: false, inside: false }];
  });
  const f = runner.frame;
  const loaded = runner.firmware !== null;
  /** What went wrong with a file asked for in the menu. */
  const [failed, setFailed] = useState<string | null>(null);
  const alerts = [error, failed, f?.stopped && `${t("펌웨어가 멈췄습니다.")} ${f.stopped}`, ...opened.notes, ...(f?.circuitWarnings ?? [])].filter(Boolean) as string[];
  // The keyboard has come up: keep what is typed in sight.
  useEffect(() => {
    const show = () => {
      const input = document.activeElement;
      if (input instanceof HTMLInputElement && input.closest(".bench-panel")) requestAnimationFrame(() => input.scrollIntoView({ block: "nearest" }));
    };
    window.visualViewport?.addEventListener("resize", show);
    return () => window.visualViewport?.removeEventListener("resize", show);
  }, []);
  const stoppedAt = !running && tab !== "debug" && /^(breakpoint|watchpoint)/.test(runner.pauseEvent.reason);
  const phones = Object.keys(runner.bluetooth).sort();
  const btPart = tab.startsWith("bt:") ? tab.slice(3) : null;
  const left = asks.filter((a) => !picks[a.wire.id]).length;
  const { firmware, firmwareExample, firmwareBytes } = runner;
  // The code is not what runs: changed since it was built, or never built and
  // not the example's own (which the code tab opens untouched).
  const [stale, setStale] = useState(false);
  useEffect(() => {
    const code = project.code;
    if (!real || !code || code.built) return setStale(!!code && isStale(code));
    let there = true;
    const own = examples.find((e) => e.file === firmwareExample)?.code;
    void (own ? exampleFiles(own) : Promise.resolve(null)).then((files) => there && setStale(isStale({ ...code, built: { key: "", files: files ?? [] } })));
    return () => void (there = false);
  }, [real, project.code, firmwareExample, examples]);
  const shareFirmware = useMemo(
    () => (firmware ? { name: firmware, example: firmwareExample ?? undefined, bytes: firmwareBytes ?? undefined } : undefined),
    [firmware, firmwareExample, firmwareBytes],
  );
  const saving = (make: () => Promise<{ name: string; data: Blob } | null>) => {
    setFailed(null);
    void make().then((f) => f && handOver(f.name, f.data)).catch((e: Error) => setFailed(t("파일을 만들지 못했습니다: {error}", { error: e.message })));
  };
  const savePicture = (as: "png" | "svg") =>
    saving(async () => {
      const data = as === "svg" ? drawingOf(bench.current!) : await pictureOf(bench.current!);
      return data && { name: `${slug(opened.title)}.${as}`, data };
    });
  const saveIde = () =>
    saving(async () => {
      const { ideZip } = await import("../code/ideDownload");
      const zip = await ideZip(project.code!, opened.title);
      return { name: zip.name, data: new Blob([zip.data], { type: "application/zip" }) };
    });
  const bench = useRef<HTMLDivElement>(null);
  const saveFile = () => saveProjectFile(project, opened.title, runner, true);
  /** For the lesson panel, which knows the bundled ones itself. */
  const myLesson = useMemo(() => (lesson && !bundled(lesson.id) ? [lesson] : undefined), [lesson]);
  const tabs: [Tab, string][] = [
    ...(lesson ? [["lesson", t("실습")] as [Tab, string]] : opened.task ? [["goals", t("과제")] as [Tab, string]] : []),
    ...(asks.length ? [["wires", left ? t("선 꽂기 {n}", { n: left }) : t("선 꽂기")] as [Tab, string]] : opened.lesson ? [["edit", t("배선")] as [Tab, string]] : []),
    ["operate", t("조작")],
    ["console", t("콘솔")],
    ...phones.map((id): [Tab, string] => [`bt:${id}`, phones.length > 1 ? t("블루투스 {id}", { id }) : t("블루투스")]),
    ...(opened.code ? [["code", t("코드")] as [Tab, string]] : []),
    ...(own && !opened.task ? [["goals", t("도전")] as [Tab, string]] : []),
    ...(lesson ? [] : [["edit", t("배선")] as [Tab, string]]),
    ["wave", t("파형")],
    ["debug", t("디버그")],
    ["inside", t("보드 속")],
  ];
  /** A part tapped in the circuit: enlarged below. */
  const choose = (id: string | null) => {
    const part = project.parts.find((p) => p.id === id);
    if (!part || !enlargeable(part, PART_BY_KIND) || buttons.includes(part)) return false;
    setChosen(part.id);
    setTab("operate");
    return true;
  };
  const goals = {
    runner,
    project,
    devices,
    done: opened.done,
    onDone: (id: string) => {
      onDone(id);
      onReached(id, true);
    },
    onMissed: (id: string) => onReached(id, false),
    onTry,
    onTrying: setJudging,
    onProps: (id: string, props: Record<string, string | number>) => setProject((p) => ({ ...p, parts: p.parts.map((q) => (q.id === id ? { ...q, props: { ...q.props, ...props } } : q)) })),
    onCode: () => show("code"),
    onWiring: () => show("edit"),
  };
  const slow = running && behindBy(perf) !== null;
  const marked = held ?? (tab === "operate" && !folded ? (panel?.id ?? null) : null);

  return (
    <div className={`bench${typing && tab === "code" && !folded ? " typing" : ""}${folded ? " folded" : tab === "operate" && !panels.length ? " short" : tab === "wave" || tab === "debug" || tab === "inside" ? " tall" : tab === "edit" ? " editing" : ""}`} data-testid="bench" ref={bench}>
      {/* Without an address of its own, there is no page to go back from. */}
      {!opened.saveAs && !lesson && <Back to={onBack} />}
      <header>
        <button className="icon" onClick={onBack} aria-label={t("예제 목록으로")}>‹</button>
        <b className="bench-title">{opened.title}</b>
        <button className="icon" onClick={() => setMenu(true)} aria-label={t("회로 메뉴")}>⋯</button>
        <button className="icon" onClick={runner.reset} disabled={!loaded} aria-label={t("리셋")}>↺</button>
        {/* (As wide as the wider of its two words: the buttons beside it must not move from under a finger.) */}
        <button className="primary run" data-other={running ? t("▶ 실행") : t("⏸ 일시정지")} onClick={() => (running ? pause() : run())} disabled={!loaded}>
          {running ? t("⏸ 일시정지") : t("▶ 실행")}
        </button>
        {tryIt.length > 0 && <Tips tips={[...withPhone, ...tryIt]} onInside={() => show("inside")} />}
      </header>

      <div className="bench-circuit">
        {schematic ? (
          <SchematicView
            schematic={schematic}
            pins={runner.frame?.pins}
            visuals={visuals}
            selected={editing ? wiring.edit.sel : marked}
            onSelect={editing ? (id) => id && !wiring.edit.from && wiring.change({ mode: "pick", sel: id, adding: false, at: null, moving: null }) : choose}
            parts={project.parts}
            onAction={editing ? undefined : onAction}
            phone={{ fitKey, ...(editing ? { onEnd: wiring.onEnd, aimed: [wiring.edit.from, wiring.edit.at].filter((r) => r !== null) } : {}) }}
          />
        ) : <Canvas
          project={project}
          netOf={onlyPin}
          marks={wireMark}
          selected={editing ? wiring.edit.sel : tab === "wires" ? (wire && picks[wire] ? wire : null) : marked}
          onSelect={(id) => {
            if (choose(id)) swallowClick();
          }}
          onMovePart={wiring.moveTo}
          onAddWire={noop}
          onPropChange={onPropChange}
          onPartAction={onAction}
          visuals={visuals}
          fitKey={fitKey}
          dark={dark}
          operate
          onTap={editing ? wiring.onTap : undefined}
          aim={editing ? wiring.edit : undefined}
          onViewCenter={(p) => (wiring.center.current = p)}
          reveal={wiring.reveal}
        />}
        <button className={slow ? "bench-status slow" : "bench-status"} data-testid="bench-status" onClick={() => setSpeeding("speed")} title={t("시뮬레이션 속도")}>
          {!loaded && opened.unbuilt
            ? opened.code ? t("코드 탭에서 빌드하면 실행됩니다") : t("펌웨어가 없습니다")
            : !runner.ready || (!loaded && !error)
            ? t("불러오는 중…")
            : f
              ? `${(f.timeMs / 1000).toFixed(1)} s${running && ratio !== null ? ` · ${formatRatio(ratio)}` : ""}`
              : ""}
          {slow && ` · ${t("느림")}`}
        </button>
        <div className="tilt-stops">
          {letGo && <p role="status">{t("채점하는 동안 폰의 센서를 껐습니다.")}</p>}
          {following.filter((x) => !(tab === "operate" && !folded && panel?.id === x.on)).map((x) => <button key={x.label} onClick={x.stop}>{x.label}</button>)}
        </div>
        <div className="bench-tools">
          {!["wires", "wave", "inside"].includes(tab) && (
            <button className="view-switch" onClick={() => setDrawn(!drawn)}>{drawn ? t("브레드보드") : t("회로도")}</button>
          )}
          <button className="icon" onClick={() => setFitKey((k) => k + 1)} aria-label={t("회로 전체 보기")}>⤢</button>
          {tab !== "edit" && !schematicOn && <button className="icon" onClick={() => setDark(!dark)} aria-pressed={dark} aria-label={dark ? t("불 켜기") : t("불 끄기")}>
            {dark ? "💡" : "🌙"}
          </button>}
          {tab !== "edit" && <button
            className="icon"
            onClick={() => {
              unlockAudio();
              setSound(!sound);
            }}
            aria-pressed={sound}
            aria-label={sound ? t("소리 끄기") : t("소리 켜기")}
          >
            {sound ? "🔊" : "🔇"}
          </button>}
          {tab !== "edit" && felt && <button
            className={shaking ? "icon on" : "icon"}
            onClick={() => {
              // (At once, to know what it is; a phone set to silence may not.)
              if (!shaking) navigator.vibrate(60);
              setShaking(!shaking);
            }}
            aria-pressed={shaking}
            aria-label={shaking ? t("진동 끄기") : t("진동 켜기")}
          >
            📳
          </button>}
        </div>
        {alerts.length > 0 && (
          <div className="bench-alerts" role="alert">
            {alerts.map((a) => <p key={a}>{a}</p>)}
          </div>
        )}
      </div>

      <section
        className="bench-panel"
        // A button pressed while the keyboard is up: were the input to lose the
        // focus first, the circuit would come back and push the button from under the finger.
        onMouseDown={(e) => {
          if (pressedWhileTyping(e.target)) e.preventDefault();
        }}
        onClickCapture={(e) => {
          const input = pressedWhileTyping(e.target);
          if (input && !(e.target as Element).closest(".watch-add")) input.blur();
        }}
      >
        <nav className="bench-tabs">
          <div className="tab-row">
          {tabs.map(([id, label]) => (
            <button
              key={id}
              className={tab === id && !folded ? "on" : ""}
              aria-pressed={tab === id && !folded}
              onClick={() => show(id)}
            >
              {label}
            </button>
          ))}
          </div>
          <button className="fold" onClick={() => setFolded(!folded)} aria-expanded={!folded} aria-label={folded ? t("아래 창 펴기") : t("아래 창 접기")}>
            {folded ? "▴" : "▾"}
          </button>
        </nav>
        {opened.restored && !said && !folded && !lesson && (
          <p className="bench-restored" data-testid="restored">
            {t("고친 내용을 이어서 엽니다.")} <ConfirmButton label={t("처음부터")} question={t("고친 내용을 지우고 처음 상태로 열까요?")} yes={t("지우고 처음부터")} onYes={() => void onAgain()} />
            <button className="icon" onClick={() => setSaid(true)} aria-label={t("닫기")}>×</button>
          </p>
        )}
        {opened.behind && (
          <p className="bench-restored behind" data-testid="behind" role="alert">
            <span>{t("다른 탭에서 이 회로를 고쳤습니다. 지금 여기서 고치는 내용은 저장되지 않습니다.")}</span>
            <button onClick={() => void onReload()}>{t("그 내용 열기")}</button>
            <button onClick={() => void onKeepThis()}>{t("이 화면 것으로")}</button>
          </p>
        )}
        {opened.guest && !folded && (
          <p className="bench-restored" data-testid="guest">
            {t("받은 회로입니다. 고치거나 채점해도 내 기록에 남지 않습니다.")} <button onClick={onOwn}>{t("내 실습 열기")}</button>
          </p>
        )}
        {lesson && (
          // Kept while another tab is open: a grading run goes on, and the wiring is judged all the time.
          <div className="bench-lesson" hidden={folded || tab !== "lesson"}>
            {trying && <p className="lesson-phone" data-testid="trying">{t("내가 만든 레슨을 해 보는 중입니다.")} <button onClick={onLesson}>{t("레슨 고치기로 돌아가기")}</button> {onAnswer && <button onClick={() => void onAnswer()}>{t("완성한 내 회로와 코드 넣기")}</button>}</p>}
            <LessonPanel
              runner={runner}
              project={project}
              netlist={netlist}
              onStart={async () => {
                await onAgain();
                return true;
              }}
              onSetProp={onSetProp}
              onGrading={setJudging}
              hasBackup={false}
              onClose={noop}
              onSendToTeacher={(result, l) => setSharing({ result, lesson: l })}
              myLessons={myLesson}
              solo={{
                lesson,
                guest: opened.guest,
                intro: opened.wantsElf ? (
                  <p className="lesson-phone">
                    {lesson.code ? t("이 실습은 코드를 고쳐서 합니다. ‘코드’ 탭에서 고치고 ▶ 빌드를 누르세요. 따로 빌드한 ELF 파일이 있으면 위쪽 ⋯ 메뉴의 ‘펌웨어(ELF) 넣기’로 넣어도 됩니다.") : t("이 실습은 직접 만든 펌웨어로 합니다. 위쪽 ⋯ 메뉴의 ‘펌웨어(ELF) 넣기’에서 ELF 파일을 고르세요.")}
                  </p>
                ) : asks.length > 0 && (
                  <p className="lesson-phone" data-testid="lesson-phone">
                    {t("폰에서는 부품이 모두 꽂혀 있습니다. 설명에서 부품을 놓고 잇는 부분은 읽기만 하고, 보드로 가는 선만 꽂으세요.")}{" "}
                    <button onClick={() => show("wires")}>{left ? t("선 꽂기 ({n}개 남음)", { n: left }) : t("꽂은 선 보기")}</button>
                  </p>
                ),
              }}
            />
          </div>
        )}
        {stoppedAt && !folded && (
          <p className="bench-restored" data-testid="stopped-at">
            {t("중단점에서 멈췄습니다.")} <button onClick={() => show("debug")}>{t("디버그 보기")}</button>
          </p>
        )}
        {seen.has("wave") && (
          <div className="bench-code bench-scope" hidden={folded || tab !== "wave"}>
            <Suspense fallback={<p className="hint">{t("불러오는 중…")}</p>}>
              <Waveform runner={runner} active={tab === "wave" && !folded} parts={scopeParts} settings={scopeStart} onSettings={onScope} phone={scopePhone} />
            </Suspense>
          </div>
        )}
        {seen.has("debug") && (
          <div className="bench-code bench-debug" hidden={folded || tab !== "debug"}>
            <Suspense fallback={<p className="hint">{t("불러오는 중…")}</p>}>
              <SourceView runner={runner} built={codeSources} active={tab === "debug" && !folded} phone />
            </Suspense>
          </div>
        )}
        {seen.has("inside") && (
          <div className="bench-code" hidden={folded || tab !== "inside"}>
            <Suspense fallback={<p className="hint">{t("불러오는 중…")}</p>}>
              <Inside runner={runner} active={tab === "inside" && !folded} tips={tryIt.filter((x) => x.inside).map((x) => x.text).join(" ")} b1={board && !opened.noB1 && <HoldButton label="B1" kind={t("보드의 파란 버튼")} blue onHold={hold(board.id, "B1")} />} />
            </Suspense>
          </div>
        )}
        {seen.has("goals") && (
          <div className="bench-code" hidden={folded || tab !== "goals"}>
            {opened.task ? <TaskPanel {...goals} work={opened.task} onSend={(result) => setSharing({ result, lesson: null })} /> : (
              <Challenges
                {...goals}
                key={ownGoals.first}
                own={ownGoals.list}
                first={ownGoals.first}
                foot={ownGoals.first && <button onClick={() => setAsking(true)}>{t("‘과제로 내기’로 돌아가기")}</button>}
              />
            )}
          </div>
        )}
        {seen.has("code") && (
          <div className="bench-code" hidden={folded || tab !== "code"}>
            <Suspense fallback={<p className="hint">{t("불러오는 중…")}</p>}>
              <CodePanel runner={runner} code={project.code} onCode={onCode} examples={examples} codeSeq={0} visible={tab === "code"} wired={wiredPins} phone={{ onTyping: setTyping }} />
            </Suspense>
          </div>
        )}
        {!folded && !["lesson", "code", "goals", "wave", "debug", "inside"].includes(tab) && (
          <div className="bench-body">
            {tab === "edit" && apart && (
              <p className="pins-apart" data-testid="pins-apart">
                📌 {apart.say} <button onClick={() => show("code")}>{t("코드에서 고치기")}</button>
              </p>
            )}
            {tab === "edit" && <WiringPanel wiring={wiring} project={project} setProject={editProject} onSetting={setPartProp} history={history} drawn={schematicOn} auto={!lesson && !opened.task?.task.wiring.length} />}
            {tab === "wires" && lesson && (
              <WirePicker
                lesson={lesson}
                asks={asks}
                picks={picks}
                base={opened.project}
                project={project}
                active={wire}
                onActive={setWire}
                onPick={(id, signal) => setPicks(({ [id]: _, ...rest }) => (signal ? { ...rest, [id]: signal } : rest))}
                onDone={() => show("lesson")}
                onFree={() => {
                  clearHistory();
                  onFree();
                  show("edit");
                }}
              />
            )}
            {tab === "operate" && (
              <>
                <div className="big-buttons">
                  {buttons.map((p) => (
                    <HoldButton key={p.id} label={p.id} kind={PART_BY_KIND[p.kind].name} onHold={hold(p.id, p.id)} />
                  ))}
                  {board && !opened.noB1 && <HoldButton label="B1" kind={t("보드의 파란 버튼")} blue onHold={hold(board.id, "B1")} />}
                </div>
                {panels.length > 0 && (
                  <>
                    {panels.length > 1 && (
                      <div className="chips" role="group" aria-label={t("조작할 부품")}>
                        {panels.map((p) => (
                          <button key={p.id} className={p.id === panel.id ? "on" : ""} aria-pressed={p.id === panel.id} onClick={() => setChosen(p.id)}>
                            {partLabel(p, panels)}
                          </button>
                        ))}
                      </div>
                    )}
                    <Hints key={`hint-${panel.id}`} hints={touchHints(PART_BY_KIND[panel.kind])} />
                    {panel.kind === "mpu6050" && <TiltBox part={panel.id} tilt={tilt} off={judging} />}
                    {SOURCE_OF[panel.kind] && <SenseBox part={panel.id} sense={senses[SOURCE_OF[panel.kind]!]} off={judging} />}
                    <Ranges key={`range-${panel.id}`} part={panel} onPropChange={onPropChange} />
                    <Settings key={`set-${panel.id}`} part={panel} onChange={setPartProp} />
                    <Enlarged key={panel.id} part={panel} project={project} visuals={visuals} dark={dark} onPropChange={onPropChange} onAction={onAction} />
                  </>
                )}
                <PartStates parts={project.parts} visuals={visuals} now={runner.frame?.timeMs ?? 0} label={(p) => partLabel(p, project.parts)} />
              </>
            )}
            {tab === "console" && (
              <div className="chips console-as" role="group" aria-label={t("콘솔 보기")}>
                <button className={drawing ? "" : "on"} aria-pressed={!drawing} onClick={() => setDrawing(false)}>{t("글자")}</button>
                <button className={drawing ? "on" : ""} aria-pressed={drawing} onClick={() => setDrawing(true)}>{t("📈 그래프")}</button>
              </div>
            )}
            {tab === "console" && drawing && <Plot log={printed} name={opened.title} now={runner.frame?.timeMs ?? 0} />}
            {tab === "console" && !drawing && (
              <Console runner={runner}>
                {opened.files && (
                  <XmodemSend runner={runner} files={opened.files} uploaded={uploaded} onUpload={(f) => setUploaded((u) => [...u.filter((x) => x.name !== f.name), f])} />
                )}
              </Console>
            )}
            {btPart && runner.bluetooth[btPart] && <BtPhone runner={runner} part={btPart} />}
          </div>
        )}
      </section>
      {speeding === "speed" && (
        <SpeedBox
          running={running}
          onCheck={() => {
            // (It needs the processor to itself.)
            pause();
            setSpeeding("check");
          }}
          onClose={() => setSpeeding(null)}
        />
      )}
      {speeding === "check" && <PhoneCheck onClose={() => setSpeeding(null)} />}
      {menu && (
        <CircuitMenu
          title={opened.title}
          own={own ? { onRename, onDelete } : undefined}
          onShare={() => setSharing({ lesson: lesson && bundled(lesson.id) ? { id: lesson.id, title: lesson.title } : null })}
          onTask={own && !opened.task ? () => setAsking(true) : undefined}
          onLesson={(own && !opened.task) || myLesson ? { change: !!lesson, go: onLesson } : undefined}
          onCopyLesson={onCopyLesson}
          onReal={() => setReal(true)}
          onSave={saveFile}
          onPicture={savePicture}
          onIde={project.code ? saveIde : undefined}
          onHistory={opened.saveAs && opened.code ? () => setPast(true) : undefined}
          onCopy={own ? undefined : () => {
            const built = project.code?.built && firmware === CODE_ELF && firmwareBytes;
            onCopy({
              project,
              name: opened.title,
              notes: [],
              elf: built || undefined,
              firmware: firmware && !built ? { name: firmware, ...(firmwareExample ? { example: firmwareExample } : firmwareBytes ? { data: toBase64(firmwareBytes) } : {}) } : undefined,
            });
          }}
          onElf={own || opened.wantsElf ? onElf : undefined}
          onClose={() => setMenu(false)}
        />
      )}
      {real && (
        <RealBoard
          id={opened.guest ? undefined : opened.saveAs}
          title={opened.title}
          project={project}
          left={left}
          devices={devices}
          elf={firmwareBytes}
          stale={stale}
          fileName={slug(opened.title)}
          running={running}
          now={runner.frame?.timeMs ?? 0}
          pins={runner.frame?.pins}
          visuals={visuals}
          onRun={run}
          onPause={pause}
          onWatch={() => {
            setReal(false);
            show("operate");
          }}
          onClose={() => setReal(false)}
        />
      )}
      {past && (
        <HistoryBox
          id={opened.saveAs!}
          project={opened.project}
          onPick={(s) => {
            setPast(false);
            onState(s);
          }}
          onClose={() => setPast(false)}
        />
      )}
      {asking && (
        <TaskMaker
          id={opened.saveAs!}
          title={opened.title}
          project={project}
          devices={devices}
          done={opened.done}
          onSend={(task, given) => {
            setOwnGoals({ list: task.goals.filter((g) => g.check) });
            void addSent({ task, project: JSON.stringify(givenFor(JSON.parse(serialize(given, task.title)))), at: Date.now(), from: opened.saveAs });
            setSharing({ lesson: null, task, project: given });
          }}
          onTry={(list, first) => {
            setOwnGoals({ list, first });
            setAsking(false);
            show("goals");
          }}
          onClose={() => setAsking(false)}
        />
      )}
      {sharing && <Back to={() => setSharing(null)} />}
      {sharing && (
        <ShareDialog
          project={sharing.project ?? project}
          name={sharing.task?.title ?? opened.title}
          // (A task is for building; its results have the code.)
          firmware={sharing.task || opened.task ? undefined : shareFirmware}
          task={sharing.task}
          ofTask={!!opened.task && !!sharing.result}
          lesson={sharing.lesson ?? undefined}
          result={sharing.result}
          mode={sharing.result ? "teacher" : "share"}
          onSaveFile={sharing.task || (opened.task && sharing.result) ? undefined : saveFile}
          onClose={() => setSharing(null)}
        />
      )}
    </div>
  );
}

/** The parts that are wired; the same ones as long as they are (a turn of a knob makes the pins anew). */
function useDevices(wired: WiredPins | undefined): Device[] {
  const now = wired ? devicesOf(wired) : [];
  const key = JSON.stringify(now);
  return useMemo(() => now, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * The tap that opened a panel ends in a click, sent to whatever is under the
 * finger by then: a control of the panel that has just appeared there.
 */
function swallowClick() {
  const stop = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
  };
  window.addEventListener("click", stop, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", stop, { capture: true }), 300);
}

/** A part's name, with its id where the circuit has several of the kind. */
function partLabel(p: PlacedPart, all: PlacedPart[]): string {
  const name = PART_BY_KIND[p.kind].name;
  return all.filter((q) => q.kind === p.kind).length > 1 ? `${name} · ${p.id}` : name;
}

/** The input being typed in, when a button of the panel is pressed. (The code tab sees to its own.) */
function pressedWhileTyping(target: EventTarget): HTMLInputElement | null {
  const input = document.activeElement;
  const button = target instanceof Element && target.closest("button, summary");
  return button && !button.closest(".phone-code") && input instanceof HTMLInputElement && input.closest(".bench-panel") ? input : null;
}

/** The first look at the waveforms: the digital pins that are wired. */
function wiredScope(wired: string[]): ScopeSettings {
  const d = defaultScope();
  const pins = [...new Set(wired)].filter((p) => /^P[A-H]\d/.test(p) && !/^A\d$/.test(pinName(p))).slice(0, 3);
  return pins.length ? { ...d, pins, trigger: { ...d.trigger, source: pins[0] } } : d;
}

/** What to try, one at a time. */
function Tips({ tips, onInside }: { tips: Tip[]; onInside: () => void }) {
  const [i, setI] = useState(0);
  return (
    <div className="tip-row">
    <button className="tip" data-testid="tip" onClick={() => setI((i + 1) % tips.length)} disabled={tips.length < 2}>
      <b>{t("해 보기")}{tips.length > 1 && ` ${i + 1}/${tips.length}`}</b> <span>{tips[i].pc ? <em>{t("PC 화면에서")}</em> : ""} {tips[i].text}</span>
      {tips.length > 1 && <i aria-hidden="true">›</i>}
    </button>
    {tips[i].inside && <button className="tip-go" onClick={onInside}>{t("보드 속 탭")}</button>}
    </div>
  );
}

/** How to work the enlarged part: two lines, all of it when tapped. */
function Hints({ hints }: { hints: string[] }) {
  const [all, setAll] = useState(false);
  if (!hints.length) return null;
  return (
    <p className={all ? "touch-hint all" : "touch-hint"} data-testid="touch-hint" onClick={() => setAll(!all)}>
      {hints.join(" ")}
    </p>
  );
}

/** The part's quantities as plain sliders: the only way for some parts, the exact one for the others (folded). */
function Ranges({ part, onPropChange }: { part: PlacedPart; onPropChange: (id: string, key: string, value: number) => void }) {
  const def = PART_BY_KIND[part.kind];
  /** The value a touch began at: put back when the touch turns out to scroll the panel. */
  const before = useRef<number | null>(null);
  if (!def.ranges) return null;
  const sliders = Object.entries(def.ranges).map(([key, r]) => {
    const value = Number(part.props[key] ?? def.props?.[key] ?? r.min);
    // A log scale runs over 0–1000 steps, as in the inspector.
    const pos = r.log ? (Math.log(Math.max(value, r.min) / r.min) / Math.log(r.max / r.min)) * 1000 : value;
    return (
      <label key={key} className="range">
        <span>{r.label}</span>
        <input
          type="range"
          min={r.log ? 0 : r.min}
          max={r.log ? 1000 : r.max}
          step={r.log ? 1 : r.step}
          value={pos}
          onPointerDown={() => (before.current = value)}
          onPointerCancel={() => before.current !== null && onPropChange(part.id, key, before.current)}
          onChange={(e) => {
            const v = Number(e.target.value);
            onPropChange(part.id, key, r.log ? Number((r.min * (r.max / r.min) ** (v / 1000)).toPrecision(3)) : v);
          }}
        />
        <b>{value} {r.unit}</b>
      </label>
    );
  });
  // Holding a sensor warms it a little: that alone does not reach every value.
  if (Object.values(def.controls ?? {}).every((c) => c.holdOnly)) return <div className="ranges">{sliders}</div>;
  return (
    <details className="ranges">
      <summary>{t("값을 정확히 맞추기")}</summary>
      {sliders}
    </details>
  );
}

/** One part alone, as large as the space allows: its controls fit a finger. */
function Enlarged({ part, project, visuals, dark, onPropChange, onAction }: {
  part: PlacedPart;
  project: Project;
  visuals: Record<string, VisualState>;
  dark: boolean;
  onPropChange: (id: string, key: string, value: number) => void;
  onAction: (part: string, action: string, down: boolean) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number>();
  // Small keys: high enough for a finger each (the panel then scrolls).
  useEffect(() => {
    const el = box.current!;
    const def = PART_BY_KIND[part.kind];
    const sizes = [...el.querySelectorAll<SVGGraphicsElement>("[data-drag], [data-action]")].map((k) => {
      const b = k.getBBox();
      return Math.min(b.width, b.height);
    });
    const smallest = Math.min(...sizes.filter((s) => s > 0));
    if (!Number.isFinite(smallest)) return;
    // No higher than the width allows: that would only add empty room.
    setHeight(Math.min(440, ((def.h + 3) * PITCH * KEY_PX) / smallest, (el.clientWidth * (def.h + 3)) / (def.w + 2)));
  }, [part.kind]);
  const alone = useMemo(() => ({ ...project, parts: [part], wires: [] }), [project, part]);
  // Its keys as buttons too: the drawing is out of a screen reader's reach.
  const [keys, setKeys] = useState<string[]>([]);
  useEffect(() => setKeys([...new Set([...box.current!.querySelectorAll("[data-action]")].map((k) => k.getAttribute("data-action")!))]), [part.kind]);
  const disturb = DISTURB[part.kind];
  return (<>
    <div ref={box} className="enlarged" data-testid="enlarged" data-part={part.id} style={{ minHeight: height }}>
      <Canvas
        project={alone}
        netOf={onlyPin}
        selected={null}
        onSelect={noop}
        onMovePart={noop}
        onAddWire={noop}
        onPropChange={onPropChange}
        onPartAction={onAction}
        visuals={visuals}
        fitKey={1}
        dark={dark}
        operate
        still
      />
    </div>
    {(keys.length > 0 || disturb || part.kind === "rfid-rc522") && (
      <details className="part-states" data-testid="part-keys">
        <summary>{t("그림 대신 버튼으로 누르기")}</summary>
        <div className="key-buttons">
          {keys.map((k) => <HoldButton key={k} label={keyName(k)} kind="" onHold={(down) => onAction(part.id, k, down)} />)}
          {/* (Water and warmth take their time.) */}
          {disturb && <HoldButton label={disturb} kind="" bare={4000} onHold={(down) => onPropChange(part.id, "disturb", down ? 1 : 0)} />}
          {part.kind === "rfid-rc522" && [{ n: 0, label: t("카드 치우기") }, ...TAGS].map((x) => (
            <button key={x.n} className={Number(part.props.card ?? 0) === x.n ? "on" : ""} aria-pressed={Number(part.props.card ?? 0) === x.n} onClick={() => onPropChange(part.id, "card", x.n)}>{x.label}</button>
          ))}
        </div>
      </details>
    )}
  </>);
}
/** What is done to a world part by holding a spot of its drawing. */
const DISTURB: Record<string, string> = { "water-tank": t("🚿 물 쓰기"), "plant-pot": t("☀ 햇볕"), "heat-box": t("문 열기") };
const keyName = (action: string) => (action.startsWith("key:") ? action.slice(4) : action === "cw" ? t("오른쪽으로 돌리기") : action === "ccw" ? t("왼쪽으로 돌리기") : t("누르기"));

/** A button held for as long as the finger (or the space bar) is down. */
/** `bare`: how long (ms) a bare "click" holds it. */
function HoldButton({ label, kind, blue, bare = 200, onHold }: { label: ReactNode; kind: string; blue?: boolean; bare?: number; onHold: (down: boolean) => void }) {
  const [down, setDown] = useState(false);
  const held = useRef(false);
  const latest = useRef(onHold);
  latest.current = onHold;
  const since = useRef(0);
  const later = useRef<ReturnType<typeof setTimeout>>(undefined);
  const set = (v: boolean) => {
    if (held.current === v) return void (v && clearTimeout(later.current));
    // Down and up at once (a screen reader's double tap): held long enough for a program to see.
    const left = v ? 0 : since.current + 120 - performance.now();
    clearTimeout(later.current);
    if (left > 0) return void (later.current = setTimeout(() => set(false), left));
    held.current = v;
    since.current = performance.now();
    setDown(v);
    latest.current(v);
  };
  // A screen reader or a switch only says "click": a short press.
  const touched = useRef(-Infinity);
  const tap = () => {
    if (performance.now() - touched.current < 1000) return;
    set(true);
    clearTimeout(later.current);
    later.current = setTimeout(() => set(false), bare);
  };
  // Gone while held (another tab): let go.
  useEffect(() => () => {
    clearTimeout(later.current);
    if (held.current) latest.current(false);
    held.current = false;
  }, []);
  return (
    <button
      className={`hold${down ? " down" : ""}${blue ? " blue" : ""}`}
      onClick={tap}
      onPointerDown={(e) => {
        touched.current = Infinity;
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // Not a live pointer (a synthetic event).
        }
        set(true);
      }}
      onPointerUp={() => {
        // (No finger is so quick: a screen reader's "click", which follows, says how long.)
        touched.current = performance.now() - since.current < 20 ? -Infinity : performance.now();
        set(false);
      }}
      onPointerCancel={() => {
        touched.current = performance.now();
        set(false);
      }}
      onLostPointerCapture={() => set(false)}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key !== " " && e.key !== "Enter") return;
        touched.current = Infinity;
        set(true);
      }}
      onKeyUp={() => {
        touched.current = performance.now();
        set(false);
      }}
      onBlur={() => set(false)}
    >
      <b>{label}</b>
      <span>{kind}</span>
    </button>
  );
}

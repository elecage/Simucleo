// "답장": what a teacher says to a student about a task or a lesson that was
// handed in, sent back as a link and kept with the work it is about.

export interface Reply {
  /** The task or the lesson, and when the student began it: whose work it is. */
  to: string;
  startedAt: string;
  title: string;
  student: string;
  text: string;
  at: string;
}
const TEXT = 1000;

/** A reply from a link, which anyone can have made. */
export function readReply(raw: unknown): Reply | undefined {
  const r = raw as Partial<Record<keyof Reply, unknown>> | null;
  if (!r || typeof r !== "object") return undefined;
  const s = (k: keyof Reply, max: number) => (typeof r[k] === "string" ? (r[k] as string).slice(0, max) : "");
  const out = { to: s("to", 100), startedAt: s("startedAt", 40), title: s("title", 120), student: s("student", 60), text: s("text", TEXT).trim(), at: s("at", 40) };
  return out.text && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(out.to) && !Number.isNaN(Date.parse(out.at)) ? out : undefined;
}

/** Those about one work, the last first. */
export const about = (all: Reply[], to: string, startedAt: string) =>
  all.filter((r) => r.to === to && r.startedAt === startedAt).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

// What a compiler's message means to someone new to C, and the change that
// is most likely meant. Messages of clang 21 and ld.lld; whatever is not
// known here is shown as it is.
import { t } from "../i18n/index.ts";
import { maskC } from "./cscan.ts";

export interface Help {
  say: string;
  fix?: { label: string; from: number; to: number; insert: string };
}

/** Calls of kit.h and the HAL a beginner's typing slip is compared with. */
const CALLS = (
  "kit_init pin_out pin_in pin_in_pullup pin_write pin_toggle pin_read millis micros wait_ms wait_us every on_edge timer_every " +
  "button_pressed button_held button_down console_line adc_read adc_volts map_range pwm_init pwm_write servo_init servo_write tone beep " +
  "oled_init oled_clear oled_text oled_show oled_line oled_rect oled_bar lcd_init lcd_print sonar_init sonar_read dht22_read " +
  "pixels_init pixels_fill pixels_show pixel_set hsv tm1637_init tm1637_number printf main " +
  "HAL_Delay HAL_GetTick HAL_GPIO_WritePin HAL_GPIO_ReadPin HAL_GPIO_TogglePin HAL_GPIO_Init HAL_Init"
).split(" ");

const KEYWORDS = new Set("auto bool break case char const continue default do double else enum extern false float for goto if inline int long register return short signed sizeof static struct switch true typedef union unsigned void volatile while".split(" "));
/** Names of the Arduino world, for programs with kit.h. */
const ARDUINO: Record<string, string> = {
  delay: "wait_ms",
  delayMicroseconds: "wait_us",
  digitalWrite: "pin_write",
  digitalRead: "pin_read",
  analogRead: "adc_read",
  HIGH: "1",
  LOW: "0",
};
/** What a phone's keyboard may write for the signs of C. */
const WIDE: Record<string, string> = { "；": ";", "，": ",", "（": "(", "）": ")", "｛": "{", "｝": "}", "“": '"', "”": '"', "‘": "'", "’": "'", "＝": "=", "＋": "+", "－": "-", "＜": "<", "＞": ">" };
const wide = new RegExp(`[${Object.keys(WIDE).join("")}]`, "g");

/** Edits from one word to the other (a swap of neighbours is one). */
export function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  return d[a.length][b.length];
}

/** The line of a `{` that the indentation says is not closed: a `}` further left takes its place. */
function unclosed(text: string): number | null {
  const stack: { line: number; indent: number }[] = [];
  for (const [i, l] of maskC(text).split("\n").entries()) {
    const indent = l.search(/\S/);
    for (const c of l) {
      if (c === "{") stack.push({ line: i + 1, indent });
      const top = c === "}" ? stack.pop() : undefined;
      if (top && indent < top.indent) return top.line;
    }
  }
  return null;
}

function nearest(word: string, text: string, call: boolean): string | null {
  // (What is called is a function; what is not is none.)
  const own = [...maskC(text, { preprocessor: false }).matchAll(/\b[A-Za-z_]\w+\b(?=(\s*\()?)/g)].filter((m) => !!m[1] === call).map((m) => m[0]);
  let best: string | null = null;
  let least = word.length < 3 ? 1 : word.length < 5 ? 1.5 : 2.5;
  for (const w of [...(call ? CALLS : []), ...KEYWORDS, ...new Set(own)]) {
    if (w === word) continue;
    // `cnt` is no slip of `int`: a word of the language only for its case.
    if (KEYWORDS.has(w) && w !== word.toLowerCase()) continue;
    // Only the case is wrong: the likeliest of all.
    const d = w.toLowerCase() === word.toLowerCase() ? 0.5 : distance(w, word);
    if (d < least) [best, least] = [w, d];
  }
  return best;
}

export interface Told {
  message: string;
  line: number | null;
  column: number | null;
}

/** `text`: the file the message is about, as it was built. */
export function errorHelp(d: Told, text: string): Help | null {
  const lines = text.split("\n");
  const start = d.line ? lines.slice(0, d.line - 1).reduce((n, l) => n + l.length + 1, 0) : null;
  // (clang counts the column in bytes: a comment in Korean before it counts for more.)
  const at = start === null || !d.column ? null : start + new TextDecoder().decode(new TextEncoder().encode(lines[d.line! - 1]).slice(0, d.column - 1)).length;
  const put = (insert: string, label: string, from = at, length = 0) => (from === null ? undefined : { label, from, to: from + length, insert });
  const m = d.message;
  let x: RegExpExecArray | null;
  const row = lines[(d.line ?? 0) - 1] ?? "";
  const bare = maskC(row, { preprocessor: false });

  if (start !== null && new RegExp(wide.source).test(bare))
    return { say: t("；나 （처럼 넓은 글자가 있습니다. 코드에는 영어 자판의 ; ( ) \"를 써야 합니다."), fix: put([...row].map((c, i) => (bare[i] === " " ? c : (WIDE[c] ?? c))).join(""), t("영어 글자로 바꾸기"), start, row.length) };
  // for (int i = 0, i < 5, i++)
  if (/\bfor\s*\(/.test(bare) && (bare.match(/;/g) ?? []).length < 2 && !/^(use of|call to)/.test(m)) return { say: t("for의 괄호 안은 쉼표가 아니라 ;로 나눕니다. 예: for (int i = 0; i < 5; i++)") };
  if ((x = /^(?:use of undeclared identifier|call to undeclared function) '(elseif|elif|elsif)'/.exec(m))) return { say: t("else와 if는 띄어 씁니다."), fix: put("else if", t("{near|으로/로} 바꾸기", { near: "else if" }), at, x[1].length) };
  /** What of the line comes after the place of the message, comments left out. */
  const rest = at === null || start === null ? "" : bare.slice(at - start).trim();
  /** A change of what `re` finds in the line. */
  const swap = (re: RegExp, insert: string) => {
    const f = re.exec(bare);
    return f && start !== null ? put(insert, t("{near|으로/로} 바꾸기", { near: insert }), start + f.index, f[0].length) : undefined;
  };
  if (/^(expected|use of undeclared)/.test(m) && (x = /(?<!^\s*)\b(and|or)\b|\bnot\b(?=\s*[\w(!])/.exec(bare))) {
    const near = { and: "&&", or: "||" }[x[1]] ?? "!";
    return { say: t("C에서는 and를 &&, or를 ||, not을 !로 씁니다."), fix: swap(near === "!" ? /\bnot\s*/ : /(?<!^\s*)\b(and|or)\b/, near) };
  }
  if (/^expected/.test(m) && (x = /=[<>]/.exec(bare))) {
    const near = x[0] === "=<" ? "<=" : ">=";
    return { say: t("작거나 같다는 <=, 크거나 같다는 >=로 씁니다."), fix: swap(/=[<>]/, near) };
  }
  if (/^expected ';'/.test(m) && /\belse\s*\(/.test(bare)) return { say: t("else 뒤에는 조건을 쓰지 않습니다. 조건이 있으면 else if입니다."), fix: swap(/\belse(?=\s*\()/, "else if") };
  // `wait_ms 10;` (A ; in the middle would build, and do something else.)
  if (/^expected ';'/.test(m) && rest && /^\s*(?!(?:static|const|unsigned|int|float|bool|char|double|long|short|return|else|case)\b)\w+\s+[\w"-]/.test(bare)) return { say: t("함수를 부를 때는 이름 뒤에 괄호가 있어야 합니다. 예: wait_ms(10);") };
  if (/^expected ';'/.test(m) && rest) return { say: t("이 앞에서 문장이 끝나야 하는데 다른 것이 이어집니다. 빠진 기호(괄호, 쉼표, +, &&)가 있는지 보세요.") };
  if (/^expected ';'/.test(m)) return { say: t("문장 끝에 ;(세미콜론)이 빠졌습니다."), fix: put(";", t("; 넣기")) };
  if (/^expected '\)'/.test(m) && /^[\w"]/.test(rest)) return { say: t("괄호 안의 값과 값 사이에 쉼표(,)가 빠졌거나, 닫는 괄호가 빠졌습니다.") };
  if ((x = /^expected '([)\]])'/.exec(m)) && !/^([;{]|$)/.test(rest)) return { say: t("여는 괄호와 닫는 괄호의 수가 다릅니다. {c} 하나가 빠졌습니다.", { c: x[1] }) };
  if ((x = /^expected '([)\]])'/.exec(m))) return { say: t("여는 괄호와 닫는 괄호의 수가 다릅니다. {c} 하나가 빠졌습니다.", { c: x[1] }), fix: put(x[1], t("{c} 넣기", { c: x[1] })) };
  if (/^expected '}'/.test(m) && /\n\}\s*$/.test(maskC(text))) {
    // The last function is closed: one more at the end would build, with all that follows inside.
    const open = unclosed(text);
    return { say: open ? t("{n}번째 줄의 {를 }로 닫지 않았습니다. 끝나는 자리에 }를 넣으세요.", { n: open }) : t("{로 연 곳을 }로 닫지 않았습니다. 어느 { }가 짝이 없는지 보세요.") };
  }
  if (/^expected ':'/.test(m)) return { say: t("?를 쓰면 :도 있어야 합니다. 예: on ? 1 : 0") };
  if (/^expected '}'/.test(m)) return { say: t("{로 연 곳을 }로 닫지 않았습니다. 어느 { }가 짝이 없는지 보세요."), fix: put("\n}\n", t("끝에 } 넣기"), text.trimEnd().length) };
  if (/^extraneous closing brace/.test(m)) return { say: t("{와 }의 수가 맞지 않습니다. 위쪽에 }가 하나 많거나, while이나 if 뒤의 {가 빠졌습니다.") };
  if ((x = /^(?:use of undeclared identifier|call to undeclared (?:library )?function|unknown type name|no member named) '([^']+)'(?:.*?did you mean '([^']+)')?/.exec(m))) {
    const known = /"kit\.h"/.test(text) && Object.hasOwn(ARDUINO, x[1]) && ARDUINO[x[1]];
    if (known) return { say: t("{name}: 아두이노에서 쓰는 이름입니다. 여기서는 {near|을/를} 씁니다.", { name: x[1], near: known }), fix: put(known, t("{near|으로/로} 바꾸기", { near: known }), at, x[1].length) };
    if (x[1] === "Serial" && /"kit\.h"/.test(text)) return { say: t("Serial: 아두이노에서 쓰는 이름입니다. 여기서는 printf(\"%d\\r\\n\", 값);으로 콘솔에 씁니다.") };
    if (x[1] === "String") return { say: t("C에는 String이 없습니다. 글자는 char name[] = \"abc\";처럼 만듭니다.") };
    if (x[1] === "pinMode" && /"kit\.h"/.test(text)) return { say: t("pinMode: 아두이노에서 쓰는 이름입니다. 여기서는 pin_out(핀), pin_in(핀), pin_in_pullup(핀)을 씁니다.") };
    const called = at !== null && /^\w*\s*\(/.test(text.slice(at));
    const near = x[2] && !(KEYWORDS.has(x[2]) && x[2] !== x[1].toLowerCase()) ? x[2] : nearest(x[1], text, called);
    if (near) return { say: t("{name}: 이런 이름이 없습니다. {near|을/를} 쓰려던 것 같습니다.", { name: x[1], near }), fix: put(near, t("{near|으로/로} 바꾸기", { near }), at, x[1].length) };
    return {
      say: m.startsWith("call")
        ? t("{name}: 이런 함수가 없습니다. 이름의 철자와 대소문자를 보세요.", { name: x[1] })
        : t("{name}: 이런 이름이 없습니다. 철자를 보고, 변수라면 쓰기 전에 int {name} = 0;처럼 만드세요. { } 안에서 만든 변수는 그 밖에서 쓸 수 없습니다.", { name: x[1] }),
    };
  }
  if ((x = /^too (few|many) arguments to function call, expected (?:at least |at most |single argument '[^']+')?(\d*).*?have (\d+)|^too (few|many) arguments/.exec(m))) {
    const few = (x[1] ?? x[4]) === "few";
    return {
      say: x[2] && x[3]
        ? t("이 함수에는 값을 {need}개 넣어야 하는데 {have}개를 넣었습니다. 쉼표(,)로 나눈 것을 세어 보세요.", { need: x[2], have: x[3] })
        : few ? t("함수에 넣은 값이 모자랍니다.") : t("함수에 넣은 값이 너무 많습니다."),
    };
  }
  // (Of a " left open clang says so only as a warning; the error is about what follows.)
  const quotes = (lines[(d.line ?? 0) - 1] ?? "").replace(/\\.|'"'/g, "").split('"').length - 1;
  if (/^missing terminating '"'/.test(m) || (/^expected expression/.test(m) && quotes % 2)) return { say: t("글자를 여는 \"는 있는데 닫는 \"가 없습니다.") };
  if (/^missing terminating '''/.test(m)) return { say: t("'가 하나만 있습니다. 글자 여러 개는 \"로 감싸세요.") };
  if (/^(multi-character|character constant too long)/.test(m)) return { say: t("글자 여러 개는 '가 아니라 \"로 감쌉니다.") };
  if (/statement has empty body/.test(m)) return { say: t("이 줄 끝의 ; 때문에 뒤의 { }가 조건과 상관없이 실행됩니다. ;를 지우세요.") };
  if (/^expression result unused/.test(m)) return { say: t("값만 있고 아무 일도 하지 않는 문장입니다. 함수 이름이나 =가 빠졌는지 보세요.") };
  if (/^unterminated \/\* comment/.test(m)) return { say: t("/*로 시작한 설명을 */로 닫지 않았습니다. 그래서 그 뒤가 모두 설명으로 처리됩니다.") };
  if (/^using the result of an assignment as a condition/.test(m)) {
    const eq = at !== null && /^=\s*[\w.]+\s*(\)|&&|\|\|)/.test(text.slice(at)) ? at : null;
    return { say: t("=는 값을 넣는 기호입니다. 같은지 비교하려면 ==를 쓰세요."), fix: put("==", t("==로 바꾸기"), eq, 1) };
  }
  if (/^expected expression/.test(m)) return { say: t("여기에 값이나 계산식이 있어야 합니다. 빈 괄호나 남는 쉼표가 있는지, 앞줄에 빠진 것이 있는지 보세요.") };
  if ((x = /^\s*((?:static|const|unsigned|int|float|bool|char|double|long|short)\b(?:\s+(?:int|float|bool|char|long|short)\b)*)\s*=/.exec(bare))) return { say: t("{kw} 뒤에 변수의 이름이 있어야 합니다. 예: int count = 0;", { kw: x[1] }) };
  if (/^invalid operands to binary expression/.test(m))
    return { say: /%/.test(bare) ? t("%(나머지)는 정수끼리만 됩니다. 소수가 섞였으면 int step = cm * 20;처럼 정수 변수에 먼저 넣으세요.") : t("이 두 값은 함께 계산할 수 없습니다. 값의 종류(숫자, 글자)를 보세요.") };
  // (Only there: what is before the line has closed all it opened.)
  const depth = start === null ? 0 : [...maskC(text.slice(0, start))].reduce((n, c) => n + (c === "{" ? 1 : c === "}" ? -1 : 0), 0);
  if (depth <= 0 && /^expected (identifier or '\('|parameter declarator|function body)|^type specifier missing|must be a constant|^initializer element is not/.test(m))
    return { say: t("이 문장은 함수 밖에 있습니다. main()의 { } 안에 있어야 합니다. 위쪽에서 }로 너무 일찍 닫지 않았는지 보세요.") };
  if ((x = /^redefinition of '([^']+)'/.exec(m))) return { say: t("{name|을/를} 두 번 만들었습니다. 하나를 지우거나 이름을 바꾸세요.", { name: x[1] }) };
  if ((x = /^unused variable '([^']+)'/.exec(m)) || (x = /^variable '([^']+)' set but not used/.exec(m))) return { say: t("{name|을/를} 만들었지만 쓰지 않습니다. 그대로 두어도 돌아갑니다.", { name: x[1] }) };
  if ((x = /^'([^']+)' file not found/.exec(m))) return { say: t("{name} 파일이 없습니다. #include의 철자를 보세요.", { name: x[1] }) };
  if (/^(incompatible (integer to pointer|pointer to integer)|passing |assigning to |initializing )/.test(m)) return { say: t("넣은 값의 종류가 맞지 않습니다. 숫자 자리에 글자(\"…\")를 넣었거나, 글자 자리에 숫자를 넣지 않았는지 보세요.") };
  if (/^expression is not assignable/.test(m)) return { say: t("=의 왼쪽에는 변수가 있어야 합니다. 비교하려던 것이면 ==를 쓰세요.") };
  if (/^expected '\('/.test(m)) return { say: t("if, while, for 뒤에는 (조건)이 와야 합니다.") };
  if (/^expected '{'/.test(m)) return { say: t("{가 빠졌습니다."), fix: put("{", t("{c} 넣기", { c: "{" })) };
  if ((x = /^undefined symbol: (\S+)/.exec(m)))
    return x[1] === "main" ? { say: t("main() 함수가 없습니다. 프로그램은 int main(void)에서 시작합니다.") } : { say: t("'{name}' 함수를 쓰지만 내용이 어디에도 없습니다. 철자를 보거나 그 함수를 만드세요.", { name: x[1] }) };
  if (/section .* will not fit|overflowed by/.test(m)) return { say: t("프로그램이나 변수가 보드의 메모리(플래시 512 KB, SRAM 96 KB)보다 큽니다. 큰 배열을 줄이세요.") };
  return null;
}

/**
 * The help for each message of a build. A change is offered only for the
 * first of what is wrong with a line, and `}` at the end only if nothing
 * else is: what follows an error is often only its echo.
 */
export function helpAll(all: readonly (Told & { file: string | null; severity: string })[], textOf: (file: string | null) => string): (Help | undefined)[] {
  const helps: (Help | undefined)[] = [];
  for (const [i, d] of all.entries()) {
    const help = errorHelp(d, textOf(d.file)) ?? undefined;
    const echo = all
      .slice(0, i)
      .some((e, k) => e.file === d.file && (e.severity === "error" || !!helps[k]?.fix || /^missing terminating/.test(e.message)) && (e.line === d.line || /^expected '}'/.test(d.message)));
    helps.push(help && echo ? { say: help.say } : help);
  }
  return helps;
}

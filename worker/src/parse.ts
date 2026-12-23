// Pure parsers for the school's (欣河) classic-ASP pages. No I/O here.

export interface Option {
  value: string;
  label: string;
}

export interface Course {
  name: string;
  /** Class name(s); present on teacher and room timetables. */
  class: string | null;
  teacher: string | null;
  room: string | null;
  weekType: string | null;
}

export interface ScheduleCell {
  period: number;
  day: number;
  courses: Course[];
}

export interface Period {
  name: string;
  time: string;
  section: "morning" | "afternoon";
}

export interface ParsedTimetable {
  title: string;
  days: string[];
  periods: Period[];
  schedule: ScheduleCell[];
}

export interface ParsedMeta {
  term: string;
  terms: Option[];
  classes: Option[];
  teachers: Option[];
  rooms: Option[];
  weeks: Option[];
}

export const DAYS = ["一", "二", "三", "四", "五", "六"];

export const PERIODS: Period[] = [
  { name: "早自習", time: "07:30-07:50", section: "morning" },
  { name: "第一節", time: "08:00-08:45", section: "morning" },
  { name: "第二節", time: "09:00-09:45", section: "morning" },
  { name: "第三節", time: "10:00-10:45", section: "morning" },
  { name: "第四節", time: "11:00-11:45", section: "morning" },
  { name: "第五節", time: "13:00-13:45", section: "afternoon" },
  { name: "第六節", time: "14:00-14:45", section: "afternoon" },
  { name: "第七節", time: "15:00-15:45", section: "afternoon" },
  { name: "第八節", time: "15:55-16:40", section: "afternoon" },
  { name: "第九節", time: "16:45-17:30", section: "afternoon" },
];

const ENTITIES: Record<string, string> = { nbsp: " ", lt: "<", gt: ">", quot: '"', apos: "'", emsp: " ", amp: "&" };

export function text(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .replace(/&(?:#(\d+)|(\w+));/g, (all, code, name) =>
      code ? String.fromCodePoint(Number(code)) : (ENTITIES[name] ?? all)
    )
    .trim();
}

function parseSelect(html: string, id: string): { options: Option[]; selected: string } {
  const section = html.match(new RegExp(`<select[^>]*\\bid="${id}"[^>]*>([\\s\\S]*?)</select>`, "i"));
  const options: Option[] = [];
  let selected = "";
  for (const [, value, attrs, label] of (section?.[1] ?? "").matchAll(
    /<option\s+value="([^"]*)"([^>]*)>([^<]*)<\/option>/gi
  )) {
    if (!value || value === "aaa") continue; // "請選擇…" placeholders
    options.push({ value, label: text(label) });
    if (/\bselected\b/i.test(attrs)) selected = value;
  }
  return { options, selected };
}

/** Parses every dropdown on top.asp; null when the page is not the expected one. */
export function parseMeta(html: string): ParsedMeta | null {
  const terms = parseSelect(html, "ddlTerm");
  if (!terms.options.length || !terms.selected) return null;
  return {
    term: terms.selected,
    terms: terms.options,
    classes: parseSelect(html, "s1").options,
    teachers: parseSelect(html, "s2").options,
    rooms: parseSelect(html, "s3").options,
    weeks: parseSelect(html, "s4").options,
  };
}

// A cell holds courses separated by blank lines. Each is a `class="course"` link
// followed by one line per class / teacher / room, whose link target names its kind:
//   <a class="course">數學</a><br><a onclick="…type=teacher&…">王老師</a><span>(單週)</span><br>
export function parseCell(html: string): Course[] {
  const courses: Course[] = [];
  const add = (name: string, weekType: string | null) =>
    courses.push({ name, class: null, teacher: null, room: null, weekType });

  for (const line of html.split(/<br\s*\/?>/i)) {
    const weekType = line.match(/[單雙][週周]/)?.[0].replace("周", "週") ?? null;
    const name = line.match(/<a[^>]*class="course"[^>]*>([\s\S]*?)<\/a>/i);
    if (name) {
      add(text(name[1]), weekType);
      continue;
    }

    const value = text(line).replace(/[(（]?[單雙][週周][)）]?/g, "").trim();
    let course = courses.at(-1);
    if (!course) continue;
    if (!value) {
      // Teacher timetables print the week on a line of its own, after the class.
      course.weekType ??= weekType;
      continue;
    }

    if (weekType && weekType !== course.weekType) {
      // Teachers who alternate weeks are listed under one course; give each their own entry.
      if (course.class || course.teacher || course.room) {
        add(course.name, weekType);
        course = courses.at(-1)!;
      }
      course.weekType = weekType;
    }
    const kind = line.match(/[?&;]type=(class|teacher|room)\b/)?.[1] as "class" | "teacher" | "room" | undefined;
    const field = kind ?? (course.teacher ? "room" : "teacher");
    course[field] = course[field] ? `${course[field]}、${value}` : value;
  }
  return courses;
}

/**
 * Parses down.asp. Returns null when there is no timetable on the page, and
 * `found: false` when the source rendered a blank grid for a code it does not know.
 */
export function parseTimetable(html: string): (ParsedTimetable & { found: boolean }) | null {
  const table = html.match(/<table[^>]*class="classTable"[^>]*>([\s\S]*?)<\/table>/i);
  if (!table) return null;

  const schedule: ScheduleCell[] = [];
  let period = 0;
  for (const row of table[1].split(/<tr[^>]*>/i)) {
    const cells = [...row.matchAll(/<td([^>]*)>([\s\S]*?)<\/td>/gi)].filter((c) => c[1].includes("tdColumn"));
    if (cells.length !== DAYS.length) continue;
    cells.forEach((cell, day) => schedule.push({ period, day, courses: parseCell(cell[2]) }));
    period++;
  }
  if (!period) return null;

  const title = text(html.match(/<span[^>]*class="view_title"[^>]*>([^<]*)<\/span>/i)?.[1] ?? "") || "課表";
  return {
    title,
    days: DAYS,
    periods: PERIODS.slice(0, period),
    schedule,
    // Known codes are titled "…　高一智 班級課表"; unknown ones just "…　課表".
    found: /(班級|老師|教師|教室)課表$/.test(title) || schedule.some((c) => c.courses.length > 0),
  };
}

// ── Dates (all in Taipei time, which has no DST) ──

export interface Today {
  /** YYYY-MM-DD */
  date: string;
  /** 0 = Sunday … 6 = Saturday */
  weekday: number;
}

export function taipeiToday(now: number): Today {
  const shifted = new Date(now + 8 * 3600_000);
  return { date: shifted.toISOString().slice(0, 10), weekday: shifted.getUTCDay() };
}

/** Finds the week whose label, e.g. "第1週　(115.08.30～115.09.05)", contains the date. */
export function findWeek(weeks: Option[], date: string): string | null {
  const iso = (y: string, m: string, d: string) => `${Number(y) + 1911}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  for (const week of weeks) {
    const m = week.label.match(/(\d+)\.(\d+)\.(\d+)\D+?(\d+)\.(\d+)\.(\d+)/);
    if (m && iso(m[1], m[2], m[3]) <= date && date <= iso(m[4], m[5], m[6])) return week.value;
  }
  return null;
}

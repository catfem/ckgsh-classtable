import { cached, type Cached } from "./cache";
import { HttpError } from "./http";
import { findWeek, taipeiToday, type ParsedMeta, type ParsedTimetable } from "./parse";
import { fetchMeta, fetchTimetable, type TimetableQuery } from "./source";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const META_TTL = { fresh: HOUR, stale: 7 * DAY };
const TIMETABLE_TTL = { fresh: 15 * MINUTE, stale: 7 * DAY };

/** Which list of the term holds the codes of each type. */
export const LISTS = { class: "classes", teacher: "teachers", room: "rooms" } as const;

type Ctx = Pick<ExecutionContext, "waitUntil">;

function checkTerm(term: string | null): string | null {
  if (term && !/^\d{2,3},\d$/.test(term)) throw new HttpError(400, "學期格式錯誤，例如 115,1");
  return term || null;
}

const loadMeta = (env: Env, ctx: Ctx, term: string | null) =>
  cached(env, ctx, `meta:${term ?? "current"}`, META_TTL, () => fetchMeta(env, term));

export async function getMeta(env: Env, ctx: Ctx, term: string | null): Promise<Cached<ParsedMeta>> {
  const wanted = checkTerm(term);
  const current = await loadMeta(env, ctx, null);
  return !wanted || wanted === current.value.term ? current : loadMeta(env, ctx, wanted);
}

export function currentWeek(meta: ParsedMeta): string | null {
  return findWeek(meta.weeks, taipeiToday(Date.now()).date);
}

export interface TimetableRequest {
  type: string | null;
  code: string | null;
  term: string | null;
  week: string | null;
}

export async function getTimetable(
  env: Env,
  ctx: Ctx,
  request: TimetableRequest,
  ttl = TIMETABLE_TTL
): Promise<Cached<ParsedTimetable> & { query: TimetableQuery }> {
  const type = request.type || "class";
  const code = request.code?.trim();
  if (type !== "class" && type !== "teacher" && type !== "room") {
    throw new HttpError(400, "type 必須是 class、teacher 或 room");
  }
  if (!code) throw new HttpError(400, "缺少 code 參數");

  // Checking against the school's own lists answers wrong codes without asking the school.
  const meta = (await getMeta(env, ctx, request.term)).value;
  const { term } = meta;
  if (!meta[LISTS[type]].some((o) => o.value === code)) throw new HttpError(404, "查無此課表");
  if (request.week && !meta.weeks.some((o) => o.value === request.week)) throw new HttpError(404, "查無此週次");
  const query: TimetableQuery = { type, code, term, week: request.week || null };
  const key = `timetable:${term}:${type}:${code}:${query.week ?? ""}`;
  return { ...(await cached(env, ctx, key, ttl, () => fetchTimetable(env, query))), query };
}

// Client for the school's timetable site: slow (2–3 s per page), occasionally down, and
// timetable pages only render inside an ASP session obtained from top.asp.

import { HttpError, errorMessage, log } from "./http";
import { parseMeta, parseTimetable, type ParsedMeta, type ParsedTimetable } from "./parse";

// Most pages take 2–4 s, but now and then a request hangs and a second one is answered at
// once. So give up on the first early and be patient with the second.
const TIMEOUTS_MS = [6_000, 15_000];
const SESSION_TTL_MS = 10 * 60_000; // ASP sessions expire after 20 idle minutes
const EXPIRED = "連線已中斷";

export class SourceError extends HttpError {
  constructor(reason: string) {
    super(502, "學校課表系統暫時無法連線，請稍後再試");
    this.cause = reason;
  }
}

// IIS runs requests that share a session one at a time, so a session is checked out for
// the duration of a request instead of being shared between concurrent ones.
const idleSessions: { cookie: string; usedAt: number }[] = [];

function takeSession(): string | null {
  const session = idleSessions.pop();
  if (!session) return null;
  if (Date.now() - session.usedAt < SESSION_TTL_MS) return session.cookie;
  idleSessions.length = 0; // the rest are older still
  return null;
}

function returnSession(cookie: string): void {
  if (cookie && idleSessions.length < 10) idleSessions.push({ cookie, usedAt: Date.now() });
}

async function get(env: Env, path: string, cookie: string | null): Promise<{ html: string; cookie: string }> {
  const base = env.SOURCE_BASE_URL;
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(`${base}/${path}`, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
          "Accept-Language": "zh-TW,zh;q=0.9",
          Referer: `${base}/top.asp`,
          ...(cookie ? { Cookie: cookie } : {}),
        },
        signal: AbortSignal.timeout(TIMEOUTS_MS[attempt]),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const html = new TextDecoder("big5").decode(await response.arrayBuffer());
      const issued = response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
      return { html, cookie: issued || cookie || "" };
    } catch (e) {
      log("error", "source request failed", { path, attempt, error: errorMessage(e) });
      if (attempt === TIMEOUTS_MS.length - 1) throw new SourceError(errorMessage(e));
    }
  }
}

/** Loads the dropdown lists for a term, or for the school's current term. */
export async function fetchMeta(env: Env, term: string | null): Promise<ParsedMeta> {
  const page = await get(env, term ? `top.asp?yt=${encodeURIComponent(term)}` : "top.asp", takeSession());
  const meta = parseMeta(page.html);
  if (!meta) throw new SourceError("unexpected top.asp page");
  returnSession(page.cookie);
  if (term && meta.term !== term) throw new HttpError(404, "查無此學期");
  return meta;
}

export interface TimetableQuery {
  type: "class" | "teacher" | "room";
  code: string;
  term: string;
  week: string | null;
}

export async function fetchTimetable(env: Env, query: TimetableQuery): Promise<ParsedTimetable> {
  const params = new URLSearchParams({ sqlstr: query.code, type: query.type });
  if (query.week) {
    params.set("class", "week");
    params.set("weekno", query.week);
  }
  params.set("selArrange", "L");
  params.set("selWindow", "Left");
  params.set("yt", query.term);

  let cookie = takeSession();
  const reused = cookie !== null;
  cookie ??= (await get(env, "top.asp", null)).cookie;
  let page = await get(env, `down.asp?${params}`, cookie);
  if (reused && page.html.includes(EXPIRED)) {
    page = await get(env, `down.asp?${params}`, (await get(env, "top.asp", null)).cookie);
  }

  const timetable = parseTimetable(page.html);
  if (!timetable) throw new SourceError("unexpected down.asp page");
  returnSession(page.cookie);
  if (!timetable.found) throw new HttpError(404, "查無此課表");
  const { found: _, ...rest } = timetable;
  return rest;
}

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetMemory } from "../src/cache";
import { School } from "./school";
import { call, env, resetState } from "./setup";

let school: School;

beforeEach(async () => {
  await resetState();
  school = new School().install();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 22, 4) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000);
const TIMETABLE = "/api/timetable?type=class&code=101&term=115,1";

describe("public data", () => {
  it("serves everything the page needs in one request", async () => {
    const { status, headers, body } = await call("/api/bootstrap");
    expect(status).toBe(200);
    expect(headers.get("Cache-Control")).toBe("public, max-age=60");
    expect(body).toMatchObject({ term: "115,1", currentWeek: "17", stale: false });
    expect(body.classes[0]).toEqual({ value: "101", label: "101｜高一甲" });
    expect(school.requests).toEqual(["top.asp"]);
  });

  it("lists the requested term, not the current one", async () => {
    expect((await call("/api/classes?term=114,1")).body.classes).toEqual([{ value: "301", label: "301｜高三甲" }]);
    expect((await call("/api/weeks?term=114,1")).body.weeks[0].value).toBe("1");
    expect(school.requests).toEqual(["top.asp", "top.asp?yt=114%2C1"]);
  });

  it("returns a timetable, by default for the current term", async () => {
    const { body } = await call("/api/timetable?type=class&code=101");
    expect(body).toMatchObject({ term: "115,1", type: "class", code: "101", stale: false });
    expect(body.schedule).toHaveLength(60);
    expect(body.schedule.find((c: any) => c.period === 1 && c.day === 2).courses[0]).toMatchObject({
      name: "英語文",
      teacher: "陳小華",
      room: "語言教室",
    });
    expect((await call("/api/timetable?type=class&code=101&week=17")).body.weekNo).toBe("17");
  });

  it.each([
    ["/api/timetable?type=class", 400],
    ["/api/timetable?type=course&code=101", 400],
    ["/api/timetable?type=class&code=101&week=99", 404],
    ["/api/timetable?type=class&code=101&term=abc", 400],
    ["/api/timetable?type=class&code=999", 404],
    ["/api/timetable?type=class&code=%E9%81%B8", 404],
    ["/api/terms?term=99,9", 404],
    ["/api/nope", 404],
  ])("%s → %i", async (path, status) => {
    const response = await call(path);
    expect(response.status).toBe(status);
    expect(response.body.error).toBeTruthy();
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
});

describe("caching", () => {
  it("asks the school once for repeated requests, even from a new isolate", async () => {
    await call(TIMETABLE);
    const requests = school.requests.length;
    await call(TIMETABLE);
    resetMemory();
    await call(TIMETABLE);
    expect(school.requests).toHaveLength(requests);
  });

  it("answers from the saved copy while refreshing it", async () => {
    await call(TIMETABLE);
    school.cells = {};
    later(20);
    const second = await call(TIMETABLE);
    expect(second.body.stale).toBe(true);
    expect(second.headers.get("Cache-Control")).toBe("no-cache");
    const third = await call(TIMETABLE);
    expect(third.body.stale).toBe(false);
    expect(third.body.schedule.every((c: any) => !c.courses.length)).toBe(true);
  });

  it("keeps working from saved copies while the school's site is down", async () => {
    await call(TIMETABLE);
    await call("/api/bootstrap");
    school.down = true;
    later(10 * 24 * 60);
    resetMemory();
    const { status, body } = await call(TIMETABLE);
    expect([status, body.stale]).toEqual([200, true]);
    expect((await call("/api/bootstrap")).body.stale).toBe(true);
    const unsaved = await call("/api/timetable?type=class&code=102&term=115,1");
    expect([unsaved.status, unsaved.body.error]).toEqual([502, "學校課表系統暫時無法連線，請稍後再試"]);
  });

  it("does not hammer the site during an outage, and recovers after it", async () => {
    await call(TIMETABLE);
    school.down = true;
    later(20);
    await call(TIMETABLE);
    const requests = school.requests.length;
    await call(TIMETABLE);
    expect(school.requests).toHaveLength(requests);
    school.down = false;
    later(2);
    await call(TIMETABLE);
    expect((await call(TIMETABLE)).body.stale).toBe(false);
  });

  it("answers unknown codes without asking the school", async () => {
    await call("/api/bootstrap");
    expect((await call("/api/timetable?type=class&code=999")).status).toBe(404);
    expect(school.requests).toEqual(["top.asp"]);
  });

  it("retries a request that fails once", async () => {
    school.failNext = 1;
    expect((await call(TIMETABLE)).status).toBe(200);
  });

  it("starts a new session when the old one expired", async () => {
    await call(TIMETABLE);
    school.expireSessions();
    expect((await call("/api/timetable?type=class&code=102&term=115,1")).status).toBe(200);
  });

  it("works without a database", async () => {
    await env.DB.exec("ALTER TABLE cache RENAME TO cache_gone");
    try {
      expect((await call(TIMETABLE)).status).toBe(200);
    } finally {
      await env.DB.exec("ALTER TABLE cache_gone RENAME TO cache");
    }
  });
});

import { describe, expect, it } from "vitest";
import { findWeek, parseCell, parseMeta, parseTimetable, taipeiToday } from "../src/parse";
import { course, timetablePage } from "./school";

const blank = { class: null, teacher: null, room: null, weekType: null };

describe("parseCell", () => {
  it("reads teacher and room by the kind of link, not by position", () => {
    expect(parseCell(course("英語文", "teacher:王大明", "teacher:Amy", "room:語言教室"))).toEqual([
      { ...blank, name: "英語文", teacher: "王大明、Amy", room: "語言教室" },
    ]);
    expect(parseCell(course("數學", "class:高一甲", "room:分組1"))).toEqual([
      { ...blank, name: "數學", class: "高一甲", room: "分組1" },
    ]);
  });

  it("separates several courses in one cell", () => {
    const cell = `${course("閩南語文", "teacher:王大明")}<br />${course("客語文", "teacher:陳小華", "room:分組1")}`;
    expect(parseCell(cell).map((c) => [c.name, c.teacher, c.room])).toEqual([
      ["閩南語文", "王大明", null],
      ["客語文", "陳小華", "分組1"],
    ]);
  });

  it("finds odd and even weeks", () => {
    expect(parseCell(course("社團", "teacher:王大明 (單週)"))).toEqual([
      { ...blank, name: "社團", teacher: "王大明", weekType: "單週" },
    ]);
    expect(parseCell(course("生命領航", "teacher:王大明 (雙週)", "teacher:陳小華 (單週)"))).toEqual([
      { ...blank, name: "生命領航", teacher: "王大明", weekType: "雙週" },
      { ...blank, name: "生命領航", teacher: "陳小華", weekType: "單週" },
    ]);
  });

  it("finds the week on a line of its own, as on teacher timetables", () => {
    expect(parseCell(`${course("輔英文", "class:高一甲")}<span>(雙週)</span>`)).toEqual([
      { ...blank, name: "輔英文", class: "高一甲", weekType: "雙週" },
    ]);
  });

  it("treats a blank cell as no course", () => {
    expect(parseCell("&nbsp;")).toEqual([]);
  });
});

describe("parseTimetable", () => {
  it("places courses by period and day, skipping the lunch separator", () => {
    const page = parseTimetable(timetablePage("115學年第1學期　高一甲 班級課表", { "5_4": course("體育") }))!;
    expect(page.found).toBe(true);
    expect(page.periods).toHaveLength(10);
    expect(page.schedule.filter((c) => c.courses.length)).toEqual([
      { period: 5, day: 4, courses: [{ ...blank, name: "體育" }] },
    ]);
    expect(page.periods[5].name).toBe("第五節");
  });

  it("tells an unknown code from an empty timetable", () => {
    expect(parseTimetable(timetablePage("115學年第1學期　課表", {}))!.found).toBe(false);
    expect(parseTimetable(timetablePage("115學年第4學期　高一甲 班級課表", {}))!.found).toBe(true);
  });

  it("rejects other pages", () => {
    expect(parseTimetable("<html>連線已中斷</html>")).toBeNull();
    expect(parseMeta("<html>maintenance</html>")).toBeNull();
  });
});

describe("dates", () => {
  it("uses the Taipei calendar", () => {
    // 21:30 UTC on Sunday is 05:30 on Monday in Taipei.
    expect(taipeiToday(Date.UTC(2026, 11, 20, 21, 30))).toEqual({ date: "2026-12-21", weekday: 1 });
  });

  it("finds the week containing a date", () => {
    const weeks = [
      { value: "1", label: "第1週　(115.08.30～115.09.05)" },
      { value: "19", label: "第19週　(116.01.03～116.01.09)" },
    ];
    expect(findWeek(weeks, "2026-08-30")).toBe("1");
    expect(findWeek(weeks, "2026-09-05")).toBe("1");
    expect(findWeek(weeks, "2027-01-05")).toBe("19");
    expect(findWeek(weeks, "2026-09-06")).toBeNull();
  });
});

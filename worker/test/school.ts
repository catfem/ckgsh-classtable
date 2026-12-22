// A stand-in for the school's site: the same markup and session rules, with made-up people.

import { vi } from "vitest";

const encodeMap = new Map<string, [number, number]>();
const decoder = new TextDecoder("big5");
for (let hi = 0x81; hi <= 0xfe; hi++) {
  for (let lo = 0x40; lo <= 0xfe; lo++) {
    const char = decoder.decode(new Uint8Array([hi, lo]));
    if (char.length === 1 && char !== "\ufffd" && !encodeMap.has(char)) encodeMap.set(char, [hi, lo]);
  }
}

export function big5(value: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(
    [...value].flatMap((char) => {
      if (char.charCodeAt(0) < 0x80) return [char.charCodeAt(0)];
      const bytes = encodeMap.get(char);
      if (!bytes) throw new Error(`not in Big5: ${char}`);
      return bytes;
    })
  );
}

const link = (type: string, name: string) =>
  `<a href="javascript:void(0);" onclick="newWindow('down.asp?sqlstr=1&type=${type}&selArrange=L&yt=115%2C1', 'x', '');">${name}</a>`;

/** One course the way down.asp prints it; `lines` are "teacher:王大明 (單週)" and so on. */
export function course(name: string, ...lines: string[]): string {
  const details = lines.map((line) => {
    const [, type, value, week] = line.match(/^(\w+):(.*?)(\(.週\))?$/)!;
    return `${link(type, value.trim())}${week ? `<span>${week}</span>` : ""}<br />`;
  });
  return `<span class="focus"><a href="javascript:void(0);" class="course" onclick="newWindow('down.asp?type=course')">${name}</a></span><br />${details.join("")}`;
}

/** cells: { "period_day": html }. */
export function timetablePage(title: string, cells: Record<string, string>): string {
  const rows = Array.from({ length: 10 }, (_, period) => {
    const days = Array.from({ length: 6 }, (_, day) => {
      return `<td class="tdColumn${day === 5 ? " edge_R" : ""}">${cells[`${period}_${day}`] ?? "&nbsp;"}</td>`;
    });
    return `<tr><td class="tdHeader3">08:00<br />08:45</td><td class="tdHeader2">第<BR>節</td>${days.join("\n")}</tr>`;
  });
  rows.splice(5, 0, '<tr><td colspan="9" class="separator"></td></tr>');
  return `<html><span class="view_title">${title}</span><table class="classTable">${rows.join("\n")}</table></html>`;
}

const select = (id: string, options: [string, string][], selected?: string) =>
  `<select id="${id}" name="${id}"><option value="aaa">請選擇</option>${options
    .map(([value, label]) => `<option value="${value}"${value === selected ? ' selected="selected"' : ""}>${label}</option>`)
    .join("")}</select>`;

const WEEKS: Record<string, [string, string][]> = {
  "115,1": [
    ["16", "第16週　(115.12.13～115.12.19)"],
    ["17", "第17週　(115.12.20～115.12.26)"],
  ],
  "114,1": [["1", "第1週　(114.08.31～114.09.06)"]],
};

function topPage(term: string): string {
  return [
    select("ddlTerm", [["114,1", "114學年度上學期"], ["115,1", "115學年度上學期"]], term),
    select("s1", term === "115,1" ? [["101", "101｜高一甲"], ["102", "102｜高一乙"]] : [["301", "301｜高三甲"]]),
    select("s2", [["209", "209王大明"]]),
    select("s3", [["31", "語言教室"]]),
    select("s4", WEEKS[term] ?? []),
  ].join("\n");
}

const HTML = { "Content-Type": "text/html" };

export class School {
  down = false;
  /** Fail this many requests, then work again. */
  failNext = 0;
  /** Timetable cells for every known code. */
  cells: Record<string, string> = {
    "1_0": course("數學", "teacher:王大明"),
    "1_2": course("英語文", "teacher:陳小華", "room:語言教室"),
  };
  requests: string[] = [];
  private sessions = new Set<string>();
  private next = 0;

  expireSessions(): void {
    this.sessions.clear();
  }

  handle(request: Request): Response {
    const url = new URL(request.url);
    const page = url.pathname.split("/").pop()!;
    this.requests.push(page + url.search);
    if (this.down || this.failNext-- > 0) return new Response("down", { status: 503 });

    if (page === "top.asp") {
      const id = `ASPSESSIONID=${this.next++}`;
      this.sessions.add(id);
      const wanted = url.searchParams.get("yt");
      const term = wanted === "114,1" ? wanted : "115,1";
      return new Response(big5(topPage(term)), { headers: { ...HTML, "Set-Cookie": `${id}; path=/` } });
    }
    if (page === "down.asp") {
      if (!this.sessions.has(request.headers.get("Cookie") ?? "")) {
        return new Response(big5("<html>連線已中斷，請重新登入</html>"), { headers: HTML });
      }
      const known = ["101", "102", "209", "31"].includes(url.searchParams.get("sqlstr")!);
      const week = url.searchParams.get("weekno");
      const title = `115學年第1學期　${week ? `第${week}週 ` : ""}${known ? "高一甲 班級" : ""}課表`;
      return new Response(big5(timetablePage(title, known ? this.cells : {})), { headers: HTML });
    }
    return new Response("not found", { status: 404 });
  }

  /** Routes the Worker's outbound requests here; anything else fails loudly. */
  install(other?: (request: Request) => Response | Promise<Response>): this {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (request.url.startsWith("http://class.ckgsh.ntpc.edu.tw/classtable/")) return this.handle(request);
      if (other) return other(request);
      throw new Error(`unexpected request to ${request.url}`);
    });
    return this;
  }
}

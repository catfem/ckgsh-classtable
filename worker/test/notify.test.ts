import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addSubscription, createUser } from "../src/db";
import { sendMails, type Mail } from "../src/email";
import { runDaily } from "../src/notify";
import { School } from "./school";
import { env, resetState } from "./setup";
import { bodyOf, SmtpServer } from "./smtp";

const smtp = vi.hoisted(() => ({ connect: (() => {}) as (...args: unknown[]) => unknown }));
vi.mock("cloudflare:sockets", () => ({ connect: (...args: unknown[]) => smtp.connect(...args) }));

let server: SmtpServer;
let school: School;

beforeEach(async () => {
  await resetState();
  server = new SmtpServer();
  smtp.connect = server.connect;
  school = new School().install();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// 05:30 in Taipei on the given day of December 2026 (the 21st is a Monday).
const at = (day: number) => Date.UTC(2026, 11, day - 1, 21, 30);

async function morning(day: number, minutes = 0): Promise<string[]> {
  const now = at(day) + minutes * 60_000;
  vi.useFakeTimers({ toFake: ["Date"], now });
  const before = server.mails.length;
  const ctx = createExecutionContext();
  await runDaily(env, ctx, now);
  await waitOnExecutionContext(ctx);
  return server.mails.slice(before).map((m) => m.to);
}

async function subscribe(email: string, frequency: "daily" | "weekly" = "daily", term = "115,1") {
  const user = (await createUser(env.DB, email))!;
  await addSubscription(env.DB, user.id, { type: "class", code: "101", label: "101｜高一<甲>", term, frequency });
}

describe("morning run", () => {
  it("mails daily subscribers on days with classes, Mondays included", async () => {
    await subscribe("daily@example.com");
    expect(await morning(20)).toEqual([]); // Sunday
    expect(await morning(21)).toEqual(["daily@example.com"]); // Monday: 數學
    expect(await morning(22)).toEqual([]); // Tuesday: no classes
    expect(await morning(23)).toEqual(["daily@example.com"]); // Wednesday: 英語文
    const html = bodyOf(server.mails[1].data);
    expect(html).toContain("英語文");
    expect(html).not.toContain("數學");
    expect(html).toContain("高一&lt;甲&gt;");
  });

  it("gives each subscriber of a class their own frequency", async () => {
    await subscribe("weekly@example.com", "weekly");
    await subscribe("daily@example.com");
    expect((await morning(21)).sort()).toEqual(["daily@example.com", "weekly@example.com"]);
    const weekly = bodyOf(server.mails.find((m) => m.to === "weekly@example.com")!.data);
    expect(weekly).toContain("數學");
    expect(weekly).toContain("英語文");
    expect(await morning(23)).toEqual(["daily@example.com"]);
  });

  it("shares one timetable request and one connection between subscribers", async () => {
    for (const name of ["a", "b", "c"]) await subscribe(`${name}@example.com`);
    expect(await morning(21)).toHaveLength(3);
    expect(school.requests.filter((r) => r.startsWith("down.asp"))).toHaveLength(1);
    expect(server.connections).toBe(1);
  });

  it("sends nothing for a term that is not in session", async () => {
    await subscribe("old@example.com", "daily", "114,1");
    expect(await morning(21)).toEqual([]);
  });

  it("retries only what was not delivered on the second run", async () => {
    for (const name of ["a", "b", "c"]) await subscribe(`${name}@example.com`);
    server.reject.add("b@example.com");
    expect(await morning(21)).toEqual(["a@example.com", "c@example.com"]);
    server.reject.clear();
    expect(await morning(21, 20)).toEqual(["b@example.com"]);
    expect(await morning(21, 40)).toEqual([]);
  });

  it("recovers on the second run after the school's site was down", async () => {
    await subscribe("a@example.com");
    school.down = true;
    expect(await morning(21)).toEqual([]);
    school.down = false;
    expect(await morning(21, 20)).toEqual(["a@example.com"]);
  });
});

describe("sendMails", () => {
  const mail = (to: string): Mail => ({ to, subject: "課表", html: `<p>${"課".repeat(2000)}</p>` });
  const send = async (...to: string[]) => {
    const results: Record<string, string | null> = {};
    await sendMails(env, to.map(mail), (m, error) => void (results[m.to] = error));
    return results;
  };

  it("keeps lines within SMTP limits and the content intact", async () => {
    await send("a@example.com");
    const { data } = server.mails[0];
    expect(Math.max(...data.split("\r\n").map((l) => l.length))).toBeLessThanOrEqual(100);
    expect(bodyOf(data)).toBe(mail("").html);
  });

  it("reports a message the server refuses after DATA", async () => {
    server.dataReply = "550 Daily limit exceeded";
    expect((await send("a@example.com"))["a@example.com"]).toContain("550");
  });

  it("reconnects when the connection drops, without sending twice", async () => {
    server.dropAt = 2;
    expect(await send("a@example.com", "b@example.com", "c@example.com")).toEqual({
      "a@example.com": null,
      "b@example.com": null,
      "c@example.com": null,
    });
    expect(server.mails.map((m) => m.to)).toEqual(["a@example.com", "b@example.com", "c@example.com"]);
    expect(server.connections).toBe(2);
  });

  it("reports every message when the server cannot be reached", async () => {
    server.offline = true;
    const results = await send("a@example.com", "b@example.com");
    expect(Object.values(results)).toEqual(["connection refused", "connection refused"]);
  });
});

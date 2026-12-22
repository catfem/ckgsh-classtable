import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { School } from "./school";
import { call, env, ORIGIN, resetState } from "./setup";
import { bodyOf, SmtpServer } from "./smtp";

const smtp = vi.hoisted(() => ({ connect: (() => {}) as (...args: unknown[]) => unknown }));
vi.mock("cloudflare:sockets", () => ({ connect: (...args: unknown[]) => smtp.connect(...args) }));

let server: SmtpServer;
let portal: Request[];

beforeEach(async () => {
  await resetState();
  server = new SmtpServer();
  smtp.connect = server.connect;
  portal = [];
  new School().install(async (request) => {
    portal.push(request.clone() as Request);
    const page = new URL(request.url).pathname.split("/").pop();
    if (page === "Reg_Stu.ASP") {
      const ok = (await request.text()).includes("txtPerno=A%26B");
      return new Response(null, { status: 302, headers: { Location: ok ? "i_Stu.asp" : "stu.asp?err" } });
    }
    return new Response("<table><tr><td>Name</td><td>Test</td></tr></table>", {
      headers: { "Set-Cookie": "ASPSESSION=abc; path=/" },
    });
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 22, 4) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const register = (email = "amy@example.com", password = "secret1") =>
  call("/api/auth/register", { method: "POST", json: { email, password } });
const login = (password: string, email = "amy@example.com") =>
  call("/api/auth/login", { method: "POST", json: { email, password } });
const lastLink = () => bodyOf(server.mails.at(-1)!.data).match(/href="https:\/\/[^/]+(\/api\/auth\/verify-magic[^"]+)"/)![1];

describe("accounts", () => {
  it("registers, logs in and logs out", async () => {
    const { status, headers, cookie } = await register(" Amy@Example.com ");
    expect(status).toBe(200);
    expect(headers.get("Set-Cookie")).toMatch(/HttpOnly; Secure; SameSite=Lax/);
    expect((await call("/api/auth/me", { cookie })).body.user).toMatchObject({
      email: "amy@example.com",
      hasPassword: true,
      hasCsnBinding: false,
    });
    expect((await register()).status).toBe(409);
    expect((await login("wrong!")).status).toBe(401);
    expect((await login("secret1")).status).toBe(200);
    expect((await call("/api/auth/logout", { method: "POST", cookie })).cookie).toBe("session=");
  });

  it("changes, removes and sets the password", async () => {
    const { cookie } = await register();
    const change = (currentPassword: string, newPassword: string) =>
      call("/api/auth/change-password", { method: "POST", cookie, json: { currentPassword, newPassword } });
    expect((await change("wrong!", "secret2")).status).toBe(401);
    expect((await change("secret1", "short")).status).toBe(400);
    expect((await change("secret1", "secret2")).status).toBe(200);
    expect((await login("secret1")).status).toBe(401);
    expect((await login("secret2")).status).toBe(200);
    expect((await call("/api/auth/password", { method: "DELETE", cookie })).status).toBe(200);
    expect((await login("secret2")).status).toBe(400);
    await call("/api/auth/set-password", { method: "POST", cookie, json: { password: "secret3" } });
    expect((await login("secret3")).status).toBe(200);
  });

  it("rejects forged and expired sessions", async () => {
    const { cookie } = await register();
    expect((await call("/api/auth/me", { cookie: `${cookie.slice(0, -4)}AAAA` })).body.user).toBeNull();
    vi.setSystemTime(Date.now() + 8 * 24 * 3600_000);
    expect((await call("/api/auth/me", { cookie })).body.user).toBeNull();
    expect((await call("/api/subscriptions", { cookie })).status).toBe(401);
  });

  it("refuses changes sent by another site with the visitor's session", async () => {
    const { cookie } = await register();
    const remove = (Origin: string) => call("/api/auth/password", { method: "DELETE", cookie, headers: { Origin } });
    expect((await remove("https://evil.example")).status).toBe(403);
    expect((await remove(ORIGIN)).status).toBe(200);
  });

  it.each(["", "nope", "a@b", "x@example.com\r\nRCPT TO:<y@example.com>", "<a>@example.com"])(
    "rejects the address %j",
    async (email) => {
      expect((await register(email)).status).toBe(400);
      expect((await call("/api/auth/magic-link", { method: "POST", json: { email } })).status).toBe(400);
      expect(server.connections).toBe(0);
    }
  );
});

describe("magic links", () => {
  const request = () => call("/api/auth/magic-link", { method: "POST", json: { email: "amy@example.com" } });

  it("logs in once", async () => {
    expect((await request()).status).toBe(200);
    expect(server.mails[0].to).toBe("amy@example.com");
    const first = await call(lastLink());
    expect([first.status, first.headers.get("Location")]).toEqual([302, "/settings"]);
    expect((await call("/api/auth/me", { cookie: first.cookie })).body.user.email).toBe("amy@example.com");
    const second = await call(lastLink());
    expect([second.headers.get("Location"), second.cookie]).toEqual(["/login?error=link", ""]);
  });

  it("expires after 15 minutes", async () => {
    await request();
    vi.setSystemTime(Date.now() + 16 * 60_000);
    expect((await call(lastLink())).headers.get("Location")).toBe("/login?error=link");
  });

  it("is limited to one mail a minute, and reports delivery failures", async () => {
    await request();
    expect((await request()).status).toBe(429);
    expect(server.mails).toHaveLength(1);
    vi.setSystemTime(Date.now() + 61_000);
    server.dataReply = "550 Daily limit exceeded";
    expect((await request()).status).toBe(502);
  });
});

describe("subscriptions", () => {
  const add = (cookie: string, json: object) => call("/api/subscriptions", { method: "POST", cookie, json });
  const valid = { type: "class", code: "101", term: "115,1", frequency: "daily" };

  it("adds, pauses, sends and deletes", async () => {
    const { cookie } = await register();
    expect((await add(cookie, { ...valid, label: "<b>fake</b>" })).status).toBe(201);
    const list = async () => (await call("/api/subscriptions", { cookie })).body.subscriptions;
    const [sub] = await list();
    expect(sub).toMatchObject({ label: "101｜高一甲", term: "115,1", frequency: "daily", enabled: 1 });

    // 2026-12-22 is a Tuesday without classes; Wednesday has English.
    const resend = () => call(`/api/subscriptions/${sub.id}/resend`, { method: "POST", cookie });
    expect((await resend()).body.error).toBe("今天沒有課程");
    vi.setSystemTime(Date.UTC(2026, 11, 23, 4));
    expect((await resend()).status).toBe(200);
    expect(bodyOf(server.mails[0].data)).toContain("英語文 · 陳小華 · 語言教室");

    await call(`/api/subscriptions/${sub.id}/toggle`, { method: "PATCH", cookie, json: { enabled: 0 } });
    expect((await list())[0].enabled).toBe(0);
    await call(`/api/subscriptions/${sub.id}`, { method: "DELETE", cookie });
    expect(await list()).toEqual([]);
  });

  it("only accepts items that exist", async () => {
    const { cookie } = await register();
    for (const bad of [{ code: "選擇班級" }, { code: "" }, { type: "course" }, { term: "" }]) {
      expect((await add(cookie, { ...valid, ...bad })).status).toBe(400);
    }
    expect((await add("", valid)).status).toBe(401);
  });

  it("belongs to one user", async () => {
    const amy = (await register()).cookie;
    const bob = (await register("bob@example.com")).cookie;
    await add(amy, valid);
    const [{ id }] = (await call("/api/subscriptions", { cookie: amy })).body.subscriptions;
    await call(`/api/subscriptions/${id}`, { method: "DELETE", cookie: bob });
    expect((await call(`/api/subscriptions/${id}/resend`, { method: "POST", cookie: bob })).status).toBe(404);
    expect((await call("/api/subscriptions", { cookie: amy })).body.subscriptions).toHaveLength(1);
  });
});

describe("student portal", () => {
  it("logs in with properly encoded values and never forwards our own cookie", async () => {
    const good = await call("/api/csn/login", { method: "POST", cookie: "session=x", json: { studentId: "1", password: "A&B" } });
    expect(good.body).toMatchObject({ ok: true, info: { Name: "Test" } });
    expect(portal.every((r) => !r.headers.get("Cookie")?.includes("session="))).toBe(true);
    expect((await call("/api/csn/login", { method: "POST", json: { studentId: "1", password: "no" } })).status).toBe(401);
  });

  it("only opens pages by plain name", async () => {
    const headers = { "X-CSN-Cookie": "ASPSESSION%3Dabc" };
    expect((await call("/api/csn/stu_score", { headers })).body.html).toContain("Test");
    expect(new URL(portal[0].url).pathname).toBe("/csn/stu_score.asp");
    expect((await call("/api/csn/..%2Fadmin", { headers })).status).toBe(404);
    expect((await call("/api/csn/stu_score")).status).toBe(401);
  });

  it("binds an account without keeping the ID number readable, and never submits the hash", async () => {
    const { cookie } = await register();
    await call("/api/auth/bind-csn", { method: "POST", cookie, json: { studentId: "1", password: "A&B" } });
    const row = await env.DB.prepare("SELECT csn_password FROM users").first<{ csn_password: string }>();
    expect(row!.csn_password).toMatch(/^pbkdf2:/);
    portal.length = 0;
    expect((await call("/api/csn/auto-login", { cookie })).status).toBe(400);
    expect(portal).toHaveLength(0);
  });
});

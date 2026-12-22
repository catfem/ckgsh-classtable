import { sessionCookie, sessionToken, signToken, verifyPassword, verifyToken, type SessionUser } from "./auth";
import { claim, type Cached } from "./cache";
import { csnLogin, handleCsnLogin, handleCsnMe, handleCsnPage } from "./csn";
import * as db from "./db";
import { magicLinkMail, sendMail, testMail, type Mail } from "./email";
import { errorMessage, HttpError, json, log, preflight, readJson } from "./http";
import { buildMail, runDaily } from "./notify";
import { taipeiToday } from "./parse";
import { currentWeek, getMeta, getTimetable } from "./timetable";

interface Context {
  request: Request;
  env: Env;
  ctx: ExecutionContext;
  url: URL;
  /** Capture groups of the route's pattern. */
  params: string[];
}

type Handler = (c: Context) => Promise<Response> | Response;

const MIN_PASSWORD = 6;

// ── Helpers ──

/** Browsers may reuse fresh data for a moment; stale data is always asked for again. */
function publicData(entry: Cached<unknown>, data: object): Response {
  return json(
    { ...data, updatedAt: new Date(entry.at).toISOString(), stale: entry.stale },
    { cache: entry.stale ? "no-cache" : "public, max-age=60" }
  );
}

async function currentUser({ request, env }: Context): Promise<SessionUser | null> {
  const token = sessionToken(request);
  return token ? verifyToken(token, env.JWT_SECRET) : null;
}

async function requireUser(c: Context): Promise<SessionUser> {
  const user = await currentUser(c);
  if (!user) throw new HttpError(401, "請先登入");
  return user;
}

async function logIn({ env }: Context, user: db.User): Promise<string> {
  return sessionCookie(await signToken({ sub: user.id, email: user.email }, env.JWT_SECRET));
}

function checkEmail(value: unknown): string {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  // Also keeps CR/LF and angle brackets out of the SMTP dialogue.
  if (email.length > 254 || !/^[^\s@<>"(),:;\\[\]]+@[a-z0-9.-]+\.[a-z0-9-]+$/.test(email)) {
    throw new HttpError(400, "請輸入有效的電子郵件");
  }
  return email;
}

function checkNewPassword(value: unknown): string {
  if (typeof value !== "string" || value.length < MIN_PASSWORD) {
    throw new HttpError(400, `密碼至少需要 ${MIN_PASSWORD} 個字元`);
  }
  return value;
}

/** Limits mail a visitor can trigger to one per minute for each purpose. */
async function limitMail({ env }: Context, key: string): Promise<void> {
  if (!(await claim(env.DB, key, 60_000))) throw new HttpError(429, "寄送太頻繁，請一分鐘後再試");
}

async function deliver({ env }: Context, mail: Mail): Promise<void> {
  try {
    await sendMail(env, mail);
  } catch (e) {
    log("error", "sending mail failed", { error: errorMessage(e) });
    throw new HttpError(502, "郵件寄送失敗，請稍後再試");
  }
}

// ── Timetable data (public) ──

const list =
  (name: "terms" | "classes" | "teachers" | "rooms" | "weeks"): Handler =>
  async ({ env, ctx, url }) => {
    const meta = await getMeta(env, ctx, url.searchParams.get("term"));
    return publicData(meta, { [name]: meta.value[name] });
  };

const bootstrap: Handler = async ({ env, ctx, url }) => {
  const meta = await getMeta(env, ctx, url.searchParams.get("term"));
  return publicData(meta, { ...meta.value, currentWeek: currentWeek(meta.value) });
};

const timetable: Handler = async ({ env, ctx, url }) => {
  const get = (name: string) => url.searchParams.get(name);
  const result = await getTimetable(env, ctx, {
    type: get("type"),
    code: get("code"),
    term: get("term"),
    week: get("week"),
  });
  const { term, type, code, week } = result.query;
  return publicData(result, { ...result.value, term, type, code, ...(week ? { weekNo: week } : {}) });
};

// ── Accounts ──

const register: Handler = async (c) => {
  const body = await readJson<{ email: string; password: string }>(c.request);
  const email = checkEmail(body.email);
  const user = await db.createUser(c.env.DB, email, body.password ? checkNewPassword(body.password) : undefined);
  if (!user) throw new HttpError(409, "此電子郵件已註冊，請直接登入");
  return json({ id: user.id, email: user.email }, { cookie: await logIn(c, user) });
};

const login: Handler = async (c) => {
  const body = await readJson<{ email: string; password: string }>(c.request);
  const user = await db.getUserByEmail(c.env.DB, checkEmail(body.email));
  if (!user) throw new HttpError(404, "查無此帳號");
  if (!user.password_hash) throw new HttpError(400, "此帳號未設定密碼，請使用「寄送登入連結」");
  if (!body.password) throw new HttpError(400, "請輸入密碼");
  if (!(await verifyPassword(user.password_hash, body.password))) throw new HttpError(401, "密碼錯誤");
  return json({ id: user.id, email: user.email }, { cookie: await logIn(c, user) });
};

const magicLink: Handler = async (c) => {
  const { DB } = c.env;
  const email = checkEmail((await readJson<{ email: string }>(c.request)).email);
  await limitMail(c, `magic:${email}`);
  await db.createUser(DB, email);
  await deliver(c, magicLinkMail(email, await db.createMagicLink(DB, email)));
  return json({ message: "登入連結已寄出，請檢查信箱" });
};

const verifyMagic: Handler = async (c) => {
  const redirect = (location: string, cookie?: string) =>
    new Response(null, {
      status: 302,
      headers: { Location: location, "Cache-Control": "no-store", ...(cookie ? { "Set-Cookie": cookie } : {}) },
    });
  const email = await db.useMagicLink(c.env.DB, c.url.searchParams.get("token") ?? "");
  const user = email && (await db.getUserByEmail(c.env.DB, email));
  return user ? redirect("/settings", await logIn(c, user)) : redirect("/login?error=link");
};

const me: Handler = async (c) => {
  const session = await currentUser(c);
  const user = session && (await db.getUserById(c.env.DB, session.sub));
  if (!user) return json({ user: null });
  return json({
    user: { id: user.id, email: user.email, hasPassword: !!user.password_hash, hasCsnBinding: !!user.csn_student_id },
  });
};

const changePassword: Handler = async (c) => {
  const { sub } = await requireUser(c);
  const body = await readJson<{ currentPassword: string; newPassword: string }>(c.request);
  const next = checkNewPassword(body.newPassword);
  const user = await db.getUserById(c.env.DB, sub);
  if (!user?.password_hash) throw new HttpError(400, "此帳號未設定密碼");
  if (!(await verifyPassword(user.password_hash, body.currentPassword ?? ""))) throw new HttpError(401, "目前密碼不正確");
  await db.setPassword(c.env.DB, sub, next);
  return json({ ok: true });
};

const setPassword: Handler = async (c) => {
  const { sub } = await requireUser(c);
  await db.setPassword(c.env.DB, sub, checkNewPassword((await readJson<{ password: string }>(c.request)).password));
  return json({ ok: true });
};

const removePassword: Handler = async (c) => {
  await db.setPassword(c.env.DB, (await requireUser(c)).sub, null);
  return json({ ok: true });
};

const bindCsn: Handler = async (c) => {
  const { sub } = await requireUser(c);
  const { studentId, password } = await readJson<{ studentId: string; password: string }>(c.request);
  if (!studentId || !password) throw new HttpError(400, "學號與身分證字號為必填");
  if (!(await csnLogin(c.env, studentId, password))) throw new HttpError(401, "學號或身分證字號錯誤");
  await db.setCsnAccount(c.env.DB, sub, studentId, password);
  return json({ ok: true });
};

const unbindCsn: Handler = async (c) => {
  await db.removeCsnAccount(c.env.DB, (await requireUser(c)).sub);
  return json({ ok: true });
};

// Only a one-way hash of the portal password is stored, so there is nothing to log in with.
// Answer right away instead of submitting a login to the school that is certain to fail.
const csnAutoLogin: Handler = async (c) => {
  await requireUser(c);
  throw new HttpError(400, "請輸入學號與身分證字號登入");
};

// ── Subscriptions ──

const listSubscriptions: Handler = async (c) =>
  json({ subscriptions: await db.listSubscriptions(c.env.DB, (await requireUser(c)).sub) });

const addSubscription: Handler = async (c) => {
  const { sub } = await requireUser(c);
  const body = await readJson<{ type: string; code: string; term: string; frequency: string }>(c.request);
  const lists = { class: "classes", teacher: "teachers", room: "rooms" } as const;
  if (body.type !== "class" && body.type !== "teacher" && body.type !== "room") throw new HttpError(400, "請選擇類型");
  if (!body.term) throw new HttpError(400, "請選擇學期");

  // Take the label from the school's own list, which also proves the code exists.
  const meta = await getMeta(c.env, c.ctx, body.term);
  const item = meta.value[lists[body.type]].find((o) => o.value === body.code);
  if (!item) throw new HttpError(400, "請選擇要訂閱的項目");
  await db.addSubscription(c.env.DB, sub, {
    type: body.type,
    code: item.value,
    label: item.label,
    term: body.term,
    frequency: body.frequency === "weekly" ? "weekly" : "daily",
  });
  return json({ ok: true }, { status: 201 });
};

const deleteSubscription: Handler = async (c) => {
  await db.deleteSubscription(c.env.DB, Number(c.params[0]), (await requireUser(c)).sub);
  return json({ ok: true });
};

const toggleSubscription: Handler = async (c) => {
  const { sub } = await requireUser(c);
  const { enabled } = await readJson<{ enabled: number | boolean }>(c.request);
  await db.toggleSubscription(c.env.DB, Number(c.params[0]), sub, !!enabled);
  return json({ ok: true });
};

const resend: Handler = async (c) => {
  const user = await requireUser(c);
  const subscription = await db.getSubscription(c.env.DB, Number(c.params[0]), user.sub);
  if (!subscription) throw new HttpError(404, "查無此訂閱");
  const mail = await buildMail(c.env, c.ctx, subscription, user.email, taipeiToday(Date.now()));
  if (!mail) throw new HttpError(400, subscription.frequency === "weekly" ? "本週沒有課程" : "今天沒有課程");
  await limitMail(c, `resend:${user.sub}`);
  await deliver(c, mail);
  return json({ ok: true });
};

const testEmail: Handler = async (c) => {
  const user = await requireUser(c);
  await limitMail(c, `test:${user.sub}`);
  await deliver(c, testMail(user.email));
  return json({ success: true });
};

// ── Routes ──

const DOCS = {
  name: "classtable-api",
  version: "2.1.0",
  source: "http://class.ckgsh.ntpc.edu.tw/classtable",
  endpoints: [
    { method: "GET", path: "/api/bootstrap", desc: "Everything below for a term in one request", params: ["term (optional)"] },
    { method: "GET", path: "/api/terms", desc: "List all terms", params: [] },
    { method: "GET", path: "/api/classes", desc: "List classes for a term", params: ["term (e.g. 114,2)"] },
    { method: "GET", path: "/api/teachers", desc: "List teachers for a term", params: ["term"] },
    { method: "GET", path: "/api/rooms", desc: "List rooms for a term", params: ["term"] },
    { method: "GET", path: "/api/weeks", desc: "List weeks for a term", params: ["term"] },
    { method: "GET", path: "/api/timetable", desc: "Get timetable data", params: ["type (class|teacher|room)", "code", "term (optional)", "week (optional)"] },
    { method: "GET", path: "/api/health", desc: "Health check", params: [] },
  ],
};

const routes: [method: string, path: string | RegExp, handler: Handler][] = [
  ["GET", "/api/bootstrap", bootstrap],
  ["GET", "/api/timetable", timetable],
  ["GET", "/api/terms", list("terms")],
  ["GET", "/api/classes", list("classes")],
  ["GET", "/api/teachers", list("teachers")],
  ["GET", "/api/rooms", list("rooms")],
  ["GET", "/api/weeks", list("weeks")],
  ["GET", "/api/health", () => json({ status: "ok", time: new Date().toISOString() })],
  ["GET", "/api", () => json(DOCS)],

  ["POST", "/api/auth/register", register],
  ["POST", "/api/auth/login", login],
  ["POST", "/api/auth/magic-link", magicLink],
  ["GET", "/api/auth/verify-magic", verifyMagic],
  ["POST", "/api/auth/logout", () => json({ ok: true }, { cookie: sessionCookie("") })],
  ["GET", "/api/auth/me", me],
  ["POST", "/api/auth/change-password", changePassword],
  ["POST", "/api/auth/set-password", setPassword],
  ["DELETE", "/api/auth/password", removePassword],
  ["POST", "/api/auth/bind-csn", bindCsn],
  ["DELETE", "/api/auth/bind-csn", unbindCsn],

  ["GET", "/api/subscriptions", listSubscriptions],
  ["POST", "/api/subscriptions", addSubscription],
  ["DELETE", /^\/api\/subscriptions\/(\d+)$/, deleteSubscription],
  ["PATCH", /^\/api\/subscriptions\/(\d+)\/toggle$/, toggleSubscription],
  ["POST", /^\/api\/subscriptions\/(\d+)\/resend$/, resend],
  ["POST", "/api/test-email", testEmail],

  ["POST", "/api/csn/login", ({ request, env }) => handleCsnLogin(request, env)],
  ["GET", "/api/csn/me", ({ request, env }) => handleCsnMe(request, env)],
  ["GET", "/api/csn/auto-login", csnAutoLogin],
  ["GET", /^\/api\/csn\/(\w+(?:\.asp)?)$/i, ({ request, env, params }) => handleCsnPage(request, env, params[0])],
];

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method === "HEAD" ? "GET" : request.method;
  if (method === "OPTIONS") return preflight();

  // Cross-site requests must not act with a visitor's session.
  const origin = request.headers.get("Origin");
  if (method !== "GET" && origin && origin !== url.origin && sessionToken(request)) {
    throw new HttpError(403, "不允許跨網站請求");
  }

  for (const [routeMethod, path, handler] of routes) {
    if (routeMethod !== method) continue;
    const match = typeof path === "string" ? path === url.pathname && [] : url.pathname.match(path)?.slice(1);
    if (match) return handler({ request, env, ctx, url, params: match });
  }
  throw new HttpError(404, "Not found");
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await route(request, env, ctx);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, { status: e.status });
      log("error", "unhandled error", { path: new URL(request.url).pathname, error: errorMessage(e) });
      return json({ error: "系統發生錯誤，請稍後再試" }, { status: 500 });
    }
  },

  async scheduled(event, env, ctx) {
    await runDaily(env, ctx, event.scheduledTime);
  },
} satisfies ExportedHandler<Env>;

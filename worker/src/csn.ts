// Proxy for the school's student portal (CSN). The browser keeps the portal's session
// cookie and sends it back in X-CSN-Cookie; nothing from the portal is stored or cached here.

import { HttpError, json, readJson } from "./http";
import { text } from "./parse";

const TIMEOUT_MS = 15_000;
const HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
  Accept: "text/html,application/xhtml+xml",
};

async function request(env: Env, path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(`${env.CSN_BASE_URL}/${path}`, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new HttpError(502, "學生系統暫時無法連線，請稍後再試");
  }
}

/** Returns the portal's session cookies, or null when it rejects the login. */
export async function csnLogin(env: Env, studentId: string, password: string): Promise<string | null> {
  const cookies = new Map<string, string>();
  const collect = (response: Response) => {
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(";")[0];
      cookies.set(pair.split("=")[0], pair);
    }
  };

  collect(await request(env, "stu.asp?CHOICE=OK", { headers: HEADERS, redirect: "manual" }));
  if (!cookies.size) throw new HttpError(502, "學生系統暫時無法連線，請稍後再試");

  const login = await request(env, "Reg_Stu.ASP", {
    method: "POST",
    headers: { ...HEADERS, Cookie: [...cookies.values()].join("; ") },
    body: new URLSearchParams({ txtS_NO: studentId, txtPerno: password, LEVEL: "0", REMOTE_HOST: "1.2.3.4" }),
    redirect: "manual",
  });
  collect(login);
  if (!login.headers.get("Location")?.includes("i_Stu.asp")) return null;
  return encodeURIComponent([...cookies.values()].join("; "));
}

async function getPage(env: Env, page: string, cookie: string): Promise<{ html: string; status: number }> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(cookie);
  } catch {
    throw new HttpError(401, "未登入");
  }
  const response = await request(env, page, {
    headers: { ...HEADERS, Cookie: decoded, Referer: `${env.CSN_BASE_URL}/stu_0.ASP` },
  });
  return { html: new TextDecoder("big5").decode(await response.arrayBuffer()), status: response.status };
}

function parseStudentInfo(html: string): Record<string, string> {
  const info: Record<string, string> = {};
  for (const [row] of html.matchAll(/<tr>[\s\S]*?<\/tr>/gi)) {
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => text(m[1])).filter(Boolean);
    for (let i = 0; i + 1 < cells.length; i += 2) info[cells[i]] = cells[i + 1];
  }
  return info;
}

export async function handleCsnLogin(request: Request, env: Env): Promise<Response> {
  const { studentId, password } = await readJson<{ studentId: string; password: string }>(request);
  if (!studentId || !password) throw new HttpError(400, "學號與密碼為必填");
  const cookie = await csnLogin(env, studentId, password);
  if (!cookie) throw new HttpError(401, "登入失敗，請檢查學號與密碼");
  const { html } = await getPage(env, "stu_info.asp", cookie);
  return json({ ok: true, info: parseStudentInfo(html), cookie });
}

export async function handleCsnMe(request: Request, env: Env): Promise<Response> {
  const cookie = request.headers.get("X-CSN-Cookie");
  if (!cookie) return json({ user: null });
  const { html } = await getPage(env, "stu_info.asp", cookie);
  const info = parseStudentInfo(html);
  return json({ user: Object.keys(info).length ? info : null });
}

export async function handleCsnPage(request: Request, env: Env, page: string): Promise<Response> {
  const cookie = request.headers.get("X-CSN-Cookie");
  if (!cookie) throw new HttpError(401, "未登入");
  const { html, status } = await getPage(env, /\.asp$/i.test(page) ? page : `${page}.asp`, cookie);
  if (status === 404 || html.includes("找不到這個頁面") || html.includes("Object moved")) {
    return json({ html: "", status });
  }
  return json({ html });
}

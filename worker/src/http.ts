/** An error whose message is safe to show to the client. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-CSN-Cookie",
  "Access-Control-Max-Age": "86400",
};

export function preflight(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

/** JSON response. Not cacheable unless a Cache-Control value is given. */
export function json(data: unknown, init: { status?: number; cache?: string; cookie?: string } = {}): Response {
  const headers = new Headers({
    ...CORS_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": init.cache ?? "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  if (init.cookie) headers.append("Set-Cookie", init.cookie);
  return new Response(JSON.stringify(data), { status: init.status ?? 200, headers });
}

export async function readJson<T extends object>(request: Request): Promise<Partial<T>> {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") throw new HttpError(400, "請求格式錯誤");
  return body as Partial<T>;
}

export function log(level: "info" | "error", message: string, fields: Record<string, unknown> = {}): void {
  console[level === "error" ? "error" : "log"](JSON.stringify({ message, ...fields }));
}

export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

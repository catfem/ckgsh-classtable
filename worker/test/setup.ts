import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { D1Migration } from "cloudflare:test";
import { resetMemory } from "../src/cache";
import worker from "../src/index";

export { env };
export const ORIGIN = "https://classtable.test";

/** A clean database and a cold isolate. */
export async function resetState(): Promise<void> {
  const { TEST_MIGRATIONS } = env as unknown as { TEST_MIGRATIONS: D1Migration[] };
  await applyD1Migrations(env.DB, TEST_MIGRATIONS);
  await env.DB.batch(
    ["subscriptions", "magic_links", "users", "cache"].map((table) => env.DB.prepare(`DELETE FROM ${table}`))
  );
  resetMemory();
}

export async function call(path: string, init: { method?: string; headers?: Record<string, string>; json?: unknown; cookie?: string } = {}) {
  const { json, cookie, method } = init;
  const headers = new Headers(init.headers);
  if (json !== undefined) headers.set("Content-Type", "application/json");
  if (cookie) headers.set("Cookie", cookie);
  const request = new Request<unknown, IncomingRequestCfProperties>(`${ORIGIN}${path}`, {
    method,
    headers,
    ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
  });
  const ctx = createExecutionContext();
  const response = await worker.fetch(request, env, ctx);
  await waitOnExecutionContext(ctx);
  const text = await response.text();
  const type = response.headers.get("Content-Type") ?? "";
  return {
    status: response.status,
    headers: response.headers,
    body: (type.includes("json") ? JSON.parse(text) : text) as any,
    cookie: response.headers.get("Set-Cookie")?.split(";")[0] ?? "",
  };
}

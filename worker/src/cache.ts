// Two-level cache in front of the school site: isolate memory, then D1.
//
//   age < fresh   served as is
//   age < stale   served immediately and refreshed in the background
//   older         refreshed first; the old copy is still served if the source is down
//
// D1 keeps the last good copy of everything, so an outage at the school does not take
// this site down with it. D1 itself is optional: if it fails we fall through to the source.

import { SourceError } from "./source";
import { errorMessage, log } from "./http";

export interface Cached<T> {
  value: T;
  /** When the value was read from the source (epoch ms). */
  at: number;
  /** True when a newer copy may exist but could not be waited for. */
  stale: boolean;
}

type Entry = { value: unknown; at: number };

const MAX_MEMORY_ENTRIES = 300;
const OUTAGE_BACKOFF_MS = 60_000;
const REFRESH_LOCK_MS = 60_000;

const memory = new Map<string, Entry>();
const refreshing = new Map<string, number>();
let sourceDownUntil = 0;

function remember(key: string, entry: Entry): void {
  memory.delete(key);
  memory.set(key, entry);
  if (memory.size > MAX_MEMORY_ENTRIES) memory.delete(memory.keys().next().value!);
}

async function read(db: D1Database, key: string): Promise<Entry | null> {
  try {
    const row = await db
      .prepare("SELECT value, updated_at FROM cache WHERE key = ?")
      .bind(key)
      .first<{ value: string; updated_at: number }>();
    return row && { value: JSON.parse(row.value), at: row.updated_at };
  } catch (e) {
    log("error", "cache read failed", { key, error: errorMessage(e) });
    return null;
  }
}

async function write(db: D1Database, key: string, entry: Entry): Promise<void> {
  try {
    await db
      .prepare(
        "INSERT INTO cache (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = ?3"
      )
      .bind(key, JSON.stringify(entry.value), entry.at)
      .run();
  } catch (e) {
    log("error", "cache write failed", { key, error: errorMessage(e) });
  }
}

export async function cached<T>(
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  key: string,
  ttl: { fresh: number; stale: number },
  load: () => Promise<T>
): Promise<Cached<T>> {
  const now = Date.now();
  let hit = memory.get(key) ?? null;
  if (!hit || now - hit.at >= ttl.fresh) {
    const row = await read(env.DB, key);
    if (row && (!hit || row.at > hit.at)) remember(key, (hit = row));
  }

  const refresh = async (): Promise<Entry> => {
    try {
      const entry = { value: await load(), at: Date.now() };
      remember(key, entry);
      ctx.waitUntil(write(env.DB, key, entry));
      sourceDownUntil = 0;
      return entry;
    } catch (e) {
      if (e instanceof SourceError) sourceDownUntil = Date.now() + OUTAGE_BACKOFF_MS;
      throw e;
    }
  };

  if (hit) {
    const age = now - hit.at;
    if (age < ttl.fresh) return { ...hit, stale: false } as Cached<T>;

    const down = now < sourceDownUntil;
    if (age < ttl.stale || down) {
      // One background refresh per key at a time; the timestamp frees the slot if an
      // invocation is cut short before `finally` runs.
      if (!down && now - (refreshing.get(key) ?? 0) > REFRESH_LOCK_MS) {
        refreshing.set(key, now);
        ctx.waitUntil(
          refresh()
            .catch((e) => log("error", "background refresh failed", { key, error: errorMessage(e) }))
            .finally(() => refreshing.delete(key))
        );
      }
      return { ...hit, stale: true } as Cached<T>;
    }
  }

  try {
    return { ...(await refresh()), stale: false } as Cached<T>;
  } catch (e) {
    if (hit && e instanceof SourceError) return { ...hit, stale: true } as Cached<T>;
    throw e;
  }
}

export async function pruneCache(db: D1Database, olderThanMs: number): Promise<void> {
  await db.prepare("DELETE FROM cache WHERE updated_at < ?").bind(Date.now() - olderThanMs).run();
}

/** Atomically claims an action; false if it was already claimed within the interval. */
export async function claim(db: D1Database, action: string, intervalMs: number): Promise<boolean> {
  const now = Date.now();
  const row = await db
    .prepare(
      "INSERT INTO cache (key, value, updated_at) VALUES (?1, 'null', ?2) ON CONFLICT(key) DO UPDATE SET updated_at = ?2 WHERE updated_at <= ?3 RETURNING key"
    )
    .bind(`claim:${action}`, now, now - intervalMs)
    .first();
  return row !== null;
}

/** Test hook: forgets everything this isolate knows. */
export function resetMemory(): void {
  memory.clear();
  refreshing.clear();
  sourceDownUntil = 0;
}

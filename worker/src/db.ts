import { hashPassword } from "./auth";

export interface User {
  id: string;
  email: string;
  password_hash: string | null;
  csn_student_id: string | null;
  csn_password: string | null;
}

export interface Subscription {
  id: number;
  type: "class" | "teacher" | "room";
  code: string;
  label: string;
  term: string;
  enabled: number;
  frequency: "daily" | "weekly";
  created_at: string;
}

export type DueSubscription = Subscription & { email: string };

// ── Users ──

/** Returns null when the email is already registered. */
export async function createUser(db: D1Database, email: string, password?: string): Promise<User | null> {
  return db
    .prepare("INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?) ON CONFLICT(email) DO NOTHING RETURNING *")
    .bind(crypto.randomUUID(), email, password ? await hashPassword(password) : null)
    .first<User>();
}

export function getUserByEmail(db: D1Database, email: string): Promise<User | null> {
  return db.prepare("SELECT * FROM users WHERE email = ?").bind(email).first<User>();
}

export function getUserById(db: D1Database, id: string): Promise<User | null> {
  return db.prepare("SELECT * FROM users WHERE id = ?").bind(id).first<User>();
}

export async function setPassword(db: D1Database, userId: string, password: string | null): Promise<void> {
  const hash = password === null ? null : await hashPassword(password);
  await db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(hash, userId).run();
}

export async function setCsnAccount(db: D1Database, userId: string, studentId: string, password: string) {
  await db
    .prepare("UPDATE users SET csn_student_id = ?, csn_password = ? WHERE id = ?")
    .bind(studentId, await hashPassword(password), userId)
    .run();
}

export async function removeCsnAccount(db: D1Database, userId: string): Promise<void> {
  await db.prepare("UPDATE users SET csn_student_id = NULL, csn_password = NULL WHERE id = ?").bind(userId).run();
}

// ── Magic links ──

const MAGIC_LINK_MS = 15 * 60_000;

export async function createMagicLink(db: D1Database, email: string): Promise<string> {
  const token = crypto.randomUUID();
  await db
    .prepare("INSERT INTO magic_links (token, email, expires_at) VALUES (?, ?, ?)")
    .bind(token, email, new Date(Date.now() + MAGIC_LINK_MS).toISOString())
    .run();
  return token;
}

/** Consumes a link in one statement, so it can only ever be used once. */
export async function useMagicLink(db: D1Database, token: string): Promise<string | null> {
  // expires_at is an ISO string, so it must be compared with one: SQLite's
  // datetime('now') sorts before any same-day ISO timestamp.
  const row = await db
    .prepare("UPDATE magic_links SET used = 1 WHERE token = ? AND used = 0 AND expires_at > ? RETURNING email")
    .bind(token, new Date().toISOString())
    .first<{ email: string }>();
  return row?.email ?? null;
}

export async function pruneMagicLinks(db: D1Database): Promise<void> {
  await db
    .prepare("DELETE FROM magic_links WHERE expires_at < ?")
    .bind(new Date(Date.now() - 24 * 3600_000).toISOString())
    .run();
}

// ── Subscriptions ──

export async function listSubscriptions(db: D1Database, userId: string): Promise<Subscription[]> {
  const { results } = await db
    .prepare("SELECT * FROM subscriptions WHERE user_id = ? ORDER BY created_at DESC, id DESC")
    .bind(userId)
    .all<Subscription>();
  return results;
}

export function getSubscription(db: D1Database, id: number, userId: string): Promise<Subscription | null> {
  return db
    .prepare("SELECT * FROM subscriptions WHERE id = ? AND user_id = ?")
    .bind(id, userId)
    .first<Subscription>();
}

export async function addSubscription(
  db: D1Database,
  userId: string,
  sub: Pick<Subscription, "type" | "code" | "label" | "term" | "frequency">
): Promise<void> {
  await db
    .prepare("INSERT INTO subscriptions (user_id, type, code, label, term, frequency) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(userId, sub.type, sub.code, sub.label, sub.term, sub.frequency)
    .run();
}

export async function deleteSubscription(db: D1Database, id: number, userId: string): Promise<void> {
  await db.prepare("DELETE FROM subscriptions WHERE id = ? AND user_id = ?").bind(id, userId).run();
}

export async function toggleSubscription(db: D1Database, id: number, userId: string, enabled: boolean) {
  await db
    .prepare("UPDATE subscriptions SET enabled = ? WHERE id = ? AND user_id = ?")
    .bind(enabled ? 1 : 0, id, userId)
    .run();
}

/** Active subscriptions that have not been delivered yet on the given date. */
export async function dueSubscriptions(db: D1Database, date: string, monday: boolean): Promise<DueSubscription[]> {
  const { results } = await db
    .prepare(
      `SELECT s.*, u.email FROM subscriptions s JOIN users u ON u.id = s.user_id
       WHERE s.enabled = 1 AND (s.last_sent_on IS NULL OR s.last_sent_on <> ?) AND (s.frequency <> 'weekly' OR ?)
       ORDER BY s.term, s.type, s.code`
    )
    .bind(date, monday ? 1 : 0)
    .all<DueSubscription>();
  return results;
}

export async function markSent(db: D1Database, id: number, date: string): Promise<void> {
  await db.prepare("UPDATE subscriptions SET last_sent_on = ? WHERE id = ?").bind(date, id).run();
}

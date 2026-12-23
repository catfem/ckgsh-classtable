// Session tokens (HS256 JWT), password hashing and cookies, on Web Crypto only.

export interface SessionUser {
  sub: string;
  email: string;
}

const SESSION_SECONDS = 7 * 24 * 3600;
const encoder = new TextEncoder();

function toBase64Url(data: ArrayBuffer | Uint8Array): string {
  let binary = "";
  for (const byte of new Uint8Array(data)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
}

function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

export async function signToken(user: SessionUser, secret: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const encode = (part: object) => toBase64Url(encoder.encode(JSON.stringify(part)));
  const data = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ ...user, iat: now, exp: now + SESSION_SECONDS })}`;
  return `${data}.${toBase64Url(await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(data)))}`;
}

export async function verifyToken(token: string, secret: string): Promise<SessionUser | null> {
  try {
    const [header, payload, signature, extra] = token.split(".");
    if (!signature || extra !== undefined) return null;
    const valid = await crypto.subtle.verify(
      "HMAC",
      await hmacKey(secret),
      fromBase64Url(signature),
      encoder.encode(`${header}.${payload}`)
    );
    if (!valid) return null;
    const claims = JSON.parse(new TextDecoder().decode(fromBase64Url(payload)));
    if (!(claims.exp > Date.now() / 1000)) return null;
    return { sub: claims.sub, email: claims.email };
  } catch {
    return null;
  }
}

export function sessionToken(request: Request): string | null {
  return request.headers.get("Cookie")?.match(/(?:^|;\s*)session=([^;]+)/)?.[1] ?? null;
}

export function sessionCookie(token: string): string {
  return `session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${token ? SESSION_SECONDS : 0}`;
}

const ITERATIONS = 100_000;

async function pbkdf2(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  return crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations, hash: "SHA-256" }, key, 256);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2:${ITERATIONS}:${toBase64Url(salt)}:${toBase64Url(await pbkdf2(password, salt, ITERATIONS))}`;
}

export async function verifyPassword(stored: string, password: string): Promise<boolean> {
  const [scheme, iterations, salt, hash] = stored.split(":");
  if (scheme !== "pbkdf2" || !hash) return false;
  const expected = fromBase64Url(hash);
  const actual = await pbkdf2(password, fromBase64Url(salt), Number(iterations));
  return expected.byteLength === actual.byteLength && crypto.subtle.timingSafeEqual(expected, actual);
}

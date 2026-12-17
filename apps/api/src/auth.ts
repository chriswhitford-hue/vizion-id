import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";

export const SESSION_COOKIE = "vizion_id_session";
const SESSION_MS = 12 * 60 * 60 * 1000;
const MIN_SECRET_LENGTH = 16;

export interface AuthConfig {
  mode: "off" | "on" | "invalid";
  user: string;
  password: string;
  secret: string;
  missing: string[];
}

function flag(value: string | undefined): "off" | "on" | "invalid" {
  const text = (value ?? "").trim();
  if (text === "" || text === "0") return "off";
  if (text === "1") return "on";
  return "invalid";
}

export function readAuthConfig(env: NodeJS.ProcessEnv): AuthConfig {
  const mode = flag(env.VIZION_ID_AUTH_ENABLED);
  const user = env.VIZION_ID_ADMIN_USER ?? "";
  const password = env.VIZION_ID_ADMIN_PASSWORD ?? "";
  const secret = env.VIZION_ID_SESSION_SECRET ?? "";
  const missing: string[] = [];
  if (!user) missing.push("VIZION_ID_ADMIN_USER");
  if (!password) missing.push("VIZION_ID_ADMIN_PASSWORD");
  if (secret.length < MIN_SECRET_LENGTH) missing.push("VIZION_ID_SESSION_SECRET");
  if (mode === "on" && missing.length) return { mode: "invalid", user, password, secret, missing };
  if (mode === "invalid") return { mode: "invalid", user, password, secret, missing: ["VIZION_ID_AUTH_ENABLED"] };
  return { mode, user, password, secret, missing };
}

export function digestEqual(left: string, right: string): boolean {
  const a = createHash("sha256").update(left, "utf8").digest();
  const b = createHash("sha256").update(right, "utf8").digest();
  return timingSafeEqual(a, b);
}

export function credentialsMatch(username: string, password: string, expectedUser: string, expectedPassword: string): boolean {
  const userOk = digestEqual(username, expectedUser);
  const passwordOk = digestEqual(password, expectedPassword);
  return userOk && passwordOk;
}

const revoked = new Set<string>();

export function revokeSession(token: string): void {
  if (!token) return;
  revoked.add(createHash("sha256").update(token, "utf8").digest("hex"));
}

export function signSession(username: string, secret: string, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ u: username, exp: now + SESSION_MS }), "utf8").toString("base64url");
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

export function readSession(token: string, secret: string, now = Date.now()): { user: string } | null {
  const parts = token.split(".");
  if (parts.length !== 2 || !secret) return null;
  const [payload, signature] = parts;
  const expected = createHmac("sha256", secret).update(payload ?? "").digest("base64url");
  const left = Buffer.from(signature ?? "");
  const right = Buffer.from(expected);
  if (left.length !== right.length) {
    timingSafeEqual(right, right);
    return null;
  }
  if (!timingSafeEqual(left, right)) return null;
  if (revoked.has(createHash("sha256").update(token, "utf8").digest("hex"))) return null;
  try {
    const body = JSON.parse(Buffer.from(payload ?? "", "base64url").toString("utf8")) as { u?: unknown; exp?: unknown };
    if (typeof body.u !== "string" || !body.u || typeof body.exp !== "number" || body.exp < now) return null;
    return { user: body.u };
  } catch {
    return null;
  }
}

export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    if (key !== name) continue;
    try {
      return decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

export function sessionCookie(value: string, secure: boolean, maxAge: number): string {
  const parts = [`${SESSION_COOKIE}=${encodeURIComponent(value)}`, "HttpOnly", "SameSite=Lax", "Path=/", `Max-Age=${maxAge}`];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

function headerValue(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

export function requestIsHttps(headers: IncomingHttpHeaders): boolean {
  const forwarded = headerValue(headers["x-forwarded-proto"]).split(",")[0]?.trim().toLowerCase();
  return forwarded === "https";
}

export function isSameSiteWrite(headers: IncomingHttpHeaders): boolean {
  const site = headerValue(headers["sec-fetch-site"]).trim().toLowerCase();
  if (site) return site === "same-origin" || site === "none";
  const origin = headerValue(headers.origin).trim();
  if (!origin || origin === "null") return false;
  const host = headerValue(headers.host).trim();
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

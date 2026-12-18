import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { credentialsMatch, isSameSiteWrite, readAuthConfig, readCookie, readSession, requestIsHttps, revokeSession, sessionCookie, SESSION_COOKIE, signSession } from "./auth.js";
import { dispatch, isPrivateHost, MAX_BODY_BYTES, readRulesDirectory, safeStaticPath, watchRulesDirectory, writeRulesDirectory, createContext, type AppContext } from "./app.js";
import { handleIntellicheck, isIntellicheckPath } from "./intellicheck.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const packagedRules = path.join(root, "rules");
const dataRules = path.join(root, "data", "rules");

function staticRoot(): string {
  return process.env.STATIC_DIR ?? path.join(root, "dist");
}

function loadInitialRules(ctx: AppContext): void {
  if (fs.existsSync(path.join(dataRules, "manifest.json"))) {
    const loaded = readRulesDirectory(dataRules);
    if (loaded.pack) {
      ctx.rules = loaded.pack;
      return;
    }
    ctx.rulesError = loaded.errors.join("; ");
  }
}

function reload(ctx: AppContext, dir: string): void {
  const loaded = readRulesDirectory(dir);
  if (loaded.pack) {
    ctx.rules = loaded.pack;
    ctx.rulesError = null;
    return;
  }
  ctx.rulesError = loaded.errors.join("; ");
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".gz": "application/octet-stream",
};

function allowedOrigin(origin: string | undefined): string | null {
  if (!origin) return null;
  try {
    return isPrivateHost(new URL(origin).hostname) ? origin : null;
  } catch {
    return null;
  }
}

function send(res: http.ServerResponse, status: number, body: unknown, origin: string | undefined, extra?: Record<string, string | string[]>): void {
  const headers: Record<string, string | string[]> = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
  const reflected = allowedOrigin(origin);
  if (reflected) {
    headers["access-control-allow-origin"] = reflected;
    headers["vary"] = "origin";
    headers["access-control-allow-headers"] = "content-type";
    headers["access-control-allow-methods"] = "GET,POST,PUT,OPTIONS";
  }
  if (extra) Object.assign(headers, extra);
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

function headerValue(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

function sendText(res: http.ServerResponse, status: number, body: string, contentType: string): void {
  res.writeHead(status, { "content-type": contentType, "cache-control": "no-store" });
  res.end(body);
}

async function readBody(req: http.IncomingMessage): Promise<{ raw: string } | { status: 413 }> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) return { status: 413 };
    chunks.push(buffer);
  }
  return { raw: Buffer.concat(chunks).toString("utf8") };
}

function field(body: unknown, key: string): string {
  if (!body || typeof body !== "object") return "";
  const value = (body as Record<string, unknown>)[key];
  return typeof value === "string" ? value : "";
}

let authWarned = false;

function warnAuth(missing: string[]): void {
  if (authWarned) return;
  authWarned = true;
  console.error(`VIZION ID sign-in is enabled but incomplete (${missing.join(", ")}).`);
}

function serveStatic(res: http.ServerResponse, urlPath: string): boolean {
  const staticDir = staticRoot();
  if (!fs.existsSync(staticDir)) return false;
  const target = safeStaticPath(staticDir, urlPath === "/" ? "/index.html" : urlPath);
  if (!target) {
    res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
    res.end("Bad path");
    return true;
  }
  if (fs.existsSync(target) && fs.statSync(target).isFile()) {
    const extension = path.extname(target);
    res.writeHead(200, {
      "content-type": MIME[extension] ?? "application/octet-stream",
      "cache-control": extension === ".html" ? "no-store" : "public, max-age=3600",
    });
    fs.createReadStream(target).pipe(res);
    return true;
  }
  const extension = path.extname(urlPath);
  if (extension && extension !== ".html") {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
    return true;
  }
  const index = path.join(staticDir, "index.html");
  if (!index.startsWith(path.resolve(staticDir)) || !fs.existsSync(index)) return false;
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  fs.createReadStream(index).pipe(res);
  return true;
}

export function startServer(ctx = createContext()): http.Server {
  loadInitialRules(ctx);
  const watchers = [packagedRules, dataRules].filter((dir) => fs.existsSync(dir)).map((dir) => {
    let timer: NodeJS.Timeout | undefined;
    return watchRulesDirectory(dir, () => {
      clearTimeout(timer);
      timer = setTimeout(() => reload(ctx, dir), 150);
    });
  });
  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (req.method === "OPTIONS") {
      send(res, 204, {}, origin);
      return;
    }
    const requestUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = requestUrl.pathname.replace(/\/+$/, "") || "/";
    const url = `${pathname}${requestUrl.search}`;
    if (req.method === "GET" && pathname === "/health") {
      send(res, 200, { ok: true, status: "ok", product: "vizion-id" }, origin);
      return;
    }
    if (isIntellicheckPath(pathname)) {
      if (req.method !== "POST") {
        sendText(res, 405, "Method not allowed", "text/plain; charset=utf-8");
        return;
      }
      const uploaded = await readBody(req);
      if ("status" in uploaded) {
        sendText(res, 413, "Request is too large.", "text/plain; charset=utf-8");
        req.destroy();
        return;
      }
      try {
        const result = handleIntellicheck({
          raw: uploaded.raw,
          contentType: headerValue(req.headers["content-type"]),
          soapAction: headerValue(req.headers.soapaction),
          env: process.env,
        });
        sendText(res, result.status, result.body, result.contentType);
      } catch {
        console.error("Intellicheck request failed");
        sendText(res, 500, "Request failed", "text/plain; charset=utf-8");
      }
      return;
    }
    if (!pathname.startsWith("/api/")) {
      if (serveStatic(res, pathname)) return;
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("VIZION ID API is running. The web app has not been built yet.");
      return;
    }
    const uploaded = await readBody(req);
    if ("status" in uploaded) {
      send(res, 413, { error: "Request is too large. ID images are not accepted.", code: "PAYLOAD_TOO_LARGE" }, origin);
      req.destroy();
      return;
    }
    let body: unknown;
    const raw = uploaded.raw;
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        send(res, 400, { error: "Body must be JSON.", code: "INVALID_JSON" }, origin);
        return;
      }
    }
    const method = req.method ?? "GET";
    const auth = readAuthConfig(process.env);
    const secure = requestIsHttps(req.headers);
    if (auth.mode === "invalid") {
      warnAuth(auth.missing);
      send(res, 503, { error: "Sign-in is turned on, but this server is missing its login settings.", code: "AUTH_NOT_CONFIGURED" }, origin);
      return;
    }
    if (auth.mode === "on" && (method === "POST" || method === "PUT") && !isSameSiteWrite(req.headers)) {
      send(res, 403, { error: "This sign-in request was refused.", code: "CROSS_SITE" }, origin);
      return;
    }
    if (method === "GET" && pathname === "/api/v1/auth/me") {
      if (auth.mode === "off") {
        send(res, 200, { authenticated: false, required: false }, origin);
        return;
      }
      const session = readSession(readCookie(req.headers.cookie, SESSION_COOKIE) ?? "", auth.secret);
      if (!session) {
        send(res, 401, { authenticated: false, required: true, code: "AUTH_REQUIRED" }, origin);
        return;
      }
      send(res, 200, { authenticated: true, required: true, user: session.user }, origin);
      return;
    }
    if (method === "POST" && pathname === "/api/v1/auth/login") {
      if (auth.mode === "off") {
        send(res, 403, { error: "Sign-in is not enabled on this register.", code: "AUTH_DISABLED" }, origin);
        return;
      }
      const username = field(body, "username");
      const password = field(body, "password");
      if (!credentialsMatch(username, password, auth.user, auth.password)) {
        send(res, 401, { error: "Those credentials were not accepted.", code: "AUTH_REJECTED" }, origin);
        return;
      }
      send(res, 200, { ok: true }, origin, { "set-cookie": sessionCookie(signSession(auth.user, auth.secret), secure, 12 * 60 * 60) });
      return;
    }
    if (method === "POST" && pathname === "/api/v1/auth/logout") {
      revokeSession(readCookie(req.headers.cookie, SESSION_COOKIE) ?? "");
      send(res, 200, { ok: true }, origin, { "set-cookie": sessionCookie("", secure, 0) });
      return;
    }
    if (auth.mode === "on") {
      const session = readSession(readCookie(req.headers.cookie, SESSION_COOKIE) ?? "", auth.secret);
      if (!session) {
        send(res, 401, { error: "Sign in required.", code: "AUTH_REQUIRED" }, origin);
        return;
      }
    }
    try {
      const result = await dispatch(ctx, { method, url, body });
      if (method === "POST" && url.startsWith("/api/v1/rules/import") && result.status === 200) {
        writeRulesDirectory(dataRules, ctx.rules);
      }
      send(res, result.status, result.body, origin);
    } catch (error) {
      console.error(error instanceof Error ? error.message : "request failed");
      send(res, 500, { error: "The local verifier hit an unexpected error.", code: "INTERNAL" }, origin);
    }
  });
  server.on("close", () => {
    for (const watcher of watchers) watcher.close();
  });
  return server;
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const port = Number(process.env.PORT) || 8787;
  const host = "0.0.0.0";
  const server = startServer();
  server.listen(port, host, () => {
    console.log(`VIZION ID listening on http://${host}:${port}`);
  });
}

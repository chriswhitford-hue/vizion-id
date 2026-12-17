import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dispatch, isPrivateHost, MAX_BODY_BYTES, readRulesDirectory, safeStaticPath, watchRulesDirectory, writeRulesDirectory, createContext, type AppContext } from "./app.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const packagedRules = path.join(root, "rules");
const dataRules = path.join(root, "data", "rules");
const staticDir = process.env.STATIC_DIR ?? path.join(root, "dist");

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
};

function allowedOrigin(origin: string | undefined): string | null {
  if (!origin) return null;
  try {
    return isPrivateHost(new URL(origin).hostname) ? origin : null;
  } catch {
    return null;
  }
}

function send(res: http.ServerResponse, status: number, body: unknown, origin: string | undefined): void {
  const headers: Record<string, string> = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
  const reflected = allowedOrigin(origin);
  if (reflected) {
    headers["access-control-allow-origin"] = reflected;
    headers["vary"] = "origin";
    headers["access-control-allow-headers"] = "content-type";
    headers["access-control-allow-methods"] = "GET,POST,PUT,OPTIONS";
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

function serveStatic(res: http.ServerResponse, urlPath: string): boolean {
  if (!fs.existsSync(staticDir)) return false;
  const target = safeStaticPath(staticDir, urlPath === "/" ? "/index.html" : urlPath);
  if (!target) {
    res.writeHead(400);
    res.end("Bad path");
    return true;
  }
  const file = fs.existsSync(target) && fs.statSync(target).isFile() ? target : path.join(staticDir, "index.html");
  if (!file.startsWith(path.resolve(staticDir)) || !fs.existsSync(file)) return false;
  res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
  fs.createReadStream(file).pipe(res);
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
    const url = req.url ?? "/";
    if (!url.startsWith("/api/")) {
      if (serveStatic(res, url)) return;
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("VIZION ID API is running. The web app has not been built yet.");
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > MAX_BODY_BYTES) {
        send(res, 413, { error: "Request is too large. ID images are not accepted.", code: "PAYLOAD_TOO_LARGE" }, origin);
        req.destroy();
        return;
      }
      chunks.push(buffer);
    }
    let body: unknown;
    const raw = Buffer.concat(chunks).toString("utf8");
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        send(res, 400, { error: "Body must be JSON.", code: "INVALID_JSON" }, origin);
        return;
      }
    }
    try {
      const result = await dispatch(ctx, { method: req.method ?? "GET", url, body });
      if (req.method === "POST" && url.startsWith("/api/v1/rules/import") && result.status === 200) {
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
  const port = Number(process.env.PORT ?? 8787);
  const host = process.env.HOST ?? "0.0.0.0";
  const server = startServer();
  server.listen(port, host, () => {
    console.log(`VIZION ID listening on http://${host}:${port}`);
  });
}

import react from "@vitejs/plugin-react";
import fs from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import { visionAssets } from "./apps/web/src/vision/assets.ts";

const root = path.resolve(__dirname);

function visionFiles(): Plugin {
  const serve = (url: string | undefined, res: import("node:http").ServerResponse, next: () => void) => {
    const pathname = url?.split("?")[0] ?? "";
    const asset = visionAssets.find((item) => item.urlPath === pathname);
    if (!asset) {
      next();
      return;
    }
    if (!fs.existsSync(asset.file)) {
      res.statusCode = 404;
      res.end("Vision asset is not installed.");
      return;
    }
    res.setHeader("content-type", asset.type);
    res.setHeader("cache-control", "public, max-age=3600");
    fs.createReadStream(asset.file).pipe(res);
  };
  return {
    name: "vizion-vision-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => serve(req.url, res, next));
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => serve(req.url, res, next));
    },
    generateBundle() {
      for (const asset of visionAssets) {
        if (!fs.existsSync(asset.file)) throw new Error(`Missing vision asset ${asset.file}`);
        this.emitFile({
          type: "asset",
          fileName: asset.urlPath.replace(/^\//, ""),
          source: fs.readFileSync(asset.file),
        });
      }
    },
  };
}

export default defineConfig({
  root: path.join(root, "apps/web"),
  plugins: [visionFiles(), react()],
  resolve: {
    alias: {
      "@cds/id-verify-core": path.join(root, "packages/id-verify-core/src/index.ts"),
    },
  },
  server: {
    host: "0.0.0.0",
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:8787",
    },
  },
  preview: {
    host: "127.0.0.1",
    port: 4173,
  },
  build: {
    outDir: path.join(root, "dist"),
    emptyOutDir: true,
  },
});

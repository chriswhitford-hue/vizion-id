import react from "@vitejs/plugin-react";
import path from "node:path";
import { defineConfig } from "vite";

const root = path.resolve(__dirname);

export default defineConfig({
  root: path.join(root, "apps/web"),
  plugins: [react()],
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

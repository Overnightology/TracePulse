import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readAppVersion } from "../server/src/version";

const { version, commit } = readAppVersion();

export default defineConfig({
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(version), __APP_COMMIT__: JSON.stringify(commit) },
  server: {
    port: 5173,
    host: true,
    proxy: { "/api": "http://127.0.0.1:8787" },
    fs: { allow: [".."] }, // web-ui imports packages/server/src/wells.ts
  },
  build: { chunkSizeWarningLimit: 2500 },
});

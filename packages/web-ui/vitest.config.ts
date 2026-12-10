import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { readAppVersion } from "../server/src/version";

const { version, commit } = readAppVersion();

export default defineConfig({
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(version), __APP_COMMIT__: JSON.stringify(commit) },
  test: {
    environment: "jsdom",
    // Rendering a whole-plate report takes a few seconds on a loaded or small machine,
    // and a CI runner is both; the default 5 s fails there for no fault of the code.
    testTimeout: 20000,
    setupFiles: ["tests/setup.ts"],
    include: ["tests/**/*.test.{ts,tsx}"],
    exclude: ["e2e/**", "node_modules/**", "dist/**"],
  },
});

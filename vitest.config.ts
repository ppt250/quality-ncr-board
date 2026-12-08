import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url))
  .replace(/^([a-z]):/, (_, letter) => `${letter.toUpperCase()}:`)
  .replaceAll("\\", "/");

export default defineConfig({
  root,
  test: {
    environment: "node",
    include: ["tests/**/*.test.{ts,mts}"],
    setupFiles: ["tests/setup.ts"],
    coverage: {
      reporter: ["text", "json", "html"],
    },
  },
  resolve: {
    alias: {
      "@": root,
    },
  },
});

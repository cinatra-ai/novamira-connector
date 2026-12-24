import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Modules that only the Cinatra host has; the tests use one small stand-in.
const host = fileURLToPath(new URL("./src/__tests__/fixtures/host.tsx", import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@cinatra-ai\/(sdk-extensions|sdk-ui|design-primitives)(\/.*)?$/, replacement: host },
      { find: "next/navigation", replacement: host },
    ],
  },
  test: {
    environment: "node",
    include: ["src/__tests__/**/*.test.{ts,tsx}"],
    exclude: ["**/node_modules/**"],
  },
});

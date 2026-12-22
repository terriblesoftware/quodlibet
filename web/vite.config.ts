import solid from "vite-plugin-solid";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [solid()],
  server: {
    port: 5173,
    proxy: {
      // The Rust server; see `just dev`.
      "/api": { target: "http://127.0.0.1:7878", changeOrigin: false },
    },
  },
  build: {
    target: "es2023",
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.ts"],
  },
});

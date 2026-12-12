import { defineConfig } from "vite";

export default defineConfig({
  define: { __BUILD_ID__: JSON.stringify(Date.now().toString(36)) },
  server: {
    proxy: { "/api": "http://127.0.0.1:8000" },
  },
});

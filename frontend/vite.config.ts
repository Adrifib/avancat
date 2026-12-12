import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  define: { __BUILD_ID__: JSON.stringify(Date.now().toString(36)) },
  build: {
    // Two pages: the patient PWA (/) and the professional web (/pro/).
    // fileURLToPath keeps the entry paths valid on Windows (C:\...) too.
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        pro: fileURLToPath(new URL("./pro/index.html", import.meta.url)),
      },
    },
  },
  server: {
    proxy: { "/api": "http://127.0.0.1:8000" },
  },
});

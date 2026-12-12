import { defineConfig } from "vite";

export default defineConfig({
  define: { __BUILD_ID__: JSON.stringify(Date.now().toString(36)) },
  build: {
    // Two pages: the patient PWA (/) and the professional web (/pro/).
    rollupOptions: {
      input: {
        main: new URL("./index.html", import.meta.url).pathname,
        pro: new URL("./pro/index.html", import.meta.url).pathname,
      },
    },
  },
  server: {
    proxy: { "/api": "http://127.0.0.1:8000" },
  },
});

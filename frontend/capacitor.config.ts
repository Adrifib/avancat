import type { CapacitorConfig } from "@capacitor/cli";

// App Android que embolcalla la PWA desplegada: així té el widget del pop a la pantalla d'inici.
// La web es carrega del servidor públic (mateix origen que l'API i les galetes de sessió).
// Per apuntar a un altre servidor: DEMA_APP_URL=https://... npx cap sync android
const url = process.env.DEMA_APP_URL || "https://avancat.example.org/";

const config: CapacitorConfig = {
  appId: "cat.demamillor.app",
  appName: "Demà, millor",
  webDir: "dist",
  server: { url, cleartext: url.startsWith("http://") },
  android: { backgroundColor: "#f8fbff" },
};

export default config;

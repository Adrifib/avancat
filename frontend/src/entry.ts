import { Capacitor } from "@capacitor/core";

const KEY = "dema-entered";

/**
 * Opening the web in a browser starts on the welcome screen, even with a session open from another day: the person
 * chooses who comes in. Reloading a tab that was already inside (or going back to it), tapping a notice (its address
 * is #/…) or opening the installed app goes straight in.
 */
export function opensInside() {
  if (Capacitor.isNativePlatform() || window.matchMedia("(display-mode: standalone)").matches) return true;
  if (window.location.hash.startsWith("#/")) return true;
  const [navigation] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  if (navigation?.type === "navigate") return false; // address typed again in the same tab
  try {
    return sessionStorage.getItem(KEY) === "1";
  } catch {
    return false; // storage blocked by the browser
  }
}

/** sessionStorage lasts as long as the tab. It keeps no account data: the session is still the server's cookie. */
export function rememberEntry(inside: boolean) {
  try {
    if (inside) sessionStorage.setItem(KEY, "1");
    else sessionStorage.removeItem(KEY);
  } catch {
    // Without storage, reloading shows the welcome screen again.
  }
}

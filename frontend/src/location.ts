import type { Location } from "./types";

const round = (value: number) => Math.round(value * 10) / 10;

/** Asks the browser for the position and rounds it to one decimal (about 11 km) before it leaves the device. */
export function approximateLocation(): Promise<Location> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("Aquest dispositiu no permet obtenir la ubicació. Tria una ciutat."));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ mode: "gps", latitude: round(coords.latitude), longitude: round(coords.longitude) }),
      () => reject(new Error("No s’ha pogut obtenir la ubicació. Revisa el permís del navegador o tria una ciutat.")),
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 3_600_000 },
    );
  });
}

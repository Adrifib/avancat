import { Capacitor, registerPlugin } from "@capacitor/core";

// Pont cap al widget de la pantalla d'inici (app Android empaquetada amb Capacitor).
// A la web no fa res: només hi ha el widget de Windows, que refresca el service worker.
type WidgetBridge = { update(data: { streak: number; doneToday: boolean; today: string }): Promise<void> };
const native = registerPlugin<WidgetBridge>("WidgetBridge");

export function refreshHomeWidget(streak: number, doneToday: boolean, today: string) {
  if (Capacitor.isNativePlatform()) void native.update({ streak, doneToday, today }).catch(() => undefined);
  else navigator.serviceWorker?.controller?.postMessage({ type: "widgets:refresh" });
}

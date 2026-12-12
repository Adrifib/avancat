import { useEffect } from "react";
import { ApiError, api, write } from "../../api";

export type ReminderStatus = {
  configured: boolean;
  public_key: string | null;
  slots: string[];
  timezone: string;
  active: boolean;
  user_id: string;
  session_id: string;
  endpoint_id: string | null;
};

export type DeviceState = "unsupported" | "unconfigured" | "blocked" | "off" | "on";

const PATH = "/reminders/subscription";

export class PermissionDenied extends Error {}

const OTHER_SESSION = "La sessió ha canviat en una altra pestanya. Torna a obrir l’app i prova-ho de nou.";

export function pushSupported() {
  return window.isSecureContext && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

// One change at a time: a late clean-up must never drop a subscription that was just created.
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => undefined);
  return next;
}

async function localSubscription() {
  const registration = await navigator.serviceWorker.getRegistration("/");
  return await registration?.pushManager.getSubscription() ?? null;
}

async function matches(subscription: PushSubscription, endpointId: string | null) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(subscription.endpoint));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("") === endpointId;
}

// Every change names the session it was decided in: another tab may have signed in with another account meanwhile.
function remove(status: ReminderStatus) {
  return api<void>(PATH, { method: "DELETE", headers: { "X-Reminders-Session": status.session_id } });
}

/** What the server and this browser agree on. Repairs the pair when only one side has a subscription. */
export function readReminders(userId: string) {
  return exclusive(async (): Promise<{ status: ReminderStatus; device: DeviceState }> => {
    let status = await api<ReminderStatus>("/reminders");
    if (status.user_id !== userId) throw new Error(OTHER_SESSION);
    if (!pushSupported()) return { status, device: "unsupported" };
    if (!status.configured) return { status, device: "unconfigured" };
    const subscription = await localSubscription();
    if (status.active && subscription && Notification.permission === "granted") {
      if (!await matches(subscription, status.endpoint_id)) {
        const { endpoint, keys } = subscription.toJSON();
        status = await write<ReminderStatus>(PATH, { endpoint, keys, previous: status.endpoint_id });
      }
      return { status, device: "on" };
    }
    if (status.active) {
      await remove(status);
      status = { ...status, active: false, endpoint_id: null };
    }
    await subscription?.unsubscribe();
    return { status, device: Notification.permission === "denied" ? "blocked" : "off" };
  });
}

/** Call it from a click: the browser only asks for the permission after an explicit gesture. */
export async function enableReminders(status: ReminderStatus): Promise<ReminderStatus> {
  if (await Notification.requestPermission() !== "granted") throw new PermissionDenied();
  return exclusive(async () => {
    const registration = await navigator.serviceWorker.getRegistration("/");
    if (!registration?.active) throw new Error("L’app encara s’està preparant. Torna-ho a provar d’aquí a uns segons.");
    // While the permission was being answered, another account may have turned its own reminders on.
    if ((await api<ReminderStatus>("/reminders")).session_id !== status.session_id) throw new Error(OTHER_SESSION);
    // A leftover subscription may belong to another server key: start from a clean one.
    await (await registration.pushManager.getSubscription())?.unsubscribe();
    let subscription: PushSubscription;
    try {
      subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: status.public_key });
    } catch {
      throw new Error("El navegador no ha pogut activar els avisos. Comprova la connexió i torna-ho a provar.");
    }
    try {
      const { endpoint, keys } = subscription.toJSON();
      return await api<ReminderStatus>(PATH, {
        method: "PUT", headers: { "X-Reminders-Session": status.session_id }, body: JSON.stringify({ endpoint, keys }),
      });
    } catch (failure) {
      await subscription.unsubscribe().catch(() => undefined);
      throw failure;
    }
  });
}

export function disableReminders(status: ReminderStatus) {
  return exclusive(async () => {
    await remove(status);
    await (await localSubscription())?.unsubscribe();
  });
}

/** Drops the browser subscription when nobody is signed in here or the current account did not turn it on. */
export function useReminderOwner(ready: boolean, userId: string | null) {
  useEffect(() => {
    if (!ready || !pushSupported()) return;
    void exclusive(async () => {
      const subscription = await localSubscription();
      if (!subscription) return;
      if (userId) {
        try {
          if ((await api<ReminderStatus>("/reminders")).active) return;
        } catch (failure) {
          if (!(failure instanceof ApiError && [401, 403].includes(failure.status))) return;
        }
      }
      await subscription.unsubscribe();
    }).catch(() => undefined);
  }, [ready, userId]);
}

/** The service worker asks for Avui when the person taps the notification and the app is already open. */
export function useReminderClick(onOpen: () => void) {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return undefined;
    const listen = (event: MessageEvent) => {
      if (event.data?.type !== "dema:open-today") return;
      event.ports[0]?.postMessage("ok");
      // Same address as a fresh opening from the notification, for builds with #/ routes.
      window.location.hash = "#/avui";
      onOpen();
    };
    navigator.serviceWorker.addEventListener("message", listen);
    return () => navigator.serviceWorker.removeEventListener("message", listen);
  }, [onOpen]);
}

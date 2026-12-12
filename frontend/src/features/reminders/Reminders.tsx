import { Bell, BellOff, BellRing } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "../../api";
import { Button } from "../../ui";
import { PermissionDenied, disableReminders, enableReminders, readReminders } from "./push";
import type { DeviceState, ReminderStatus } from "./push";
import "./reminders.css";

const HELP: Partial<Record<DeviceState, string>> = {
  unsupported: "Aquest navegador no pot rebre avisos. A l’iPhone o l’iPad, afegeix primer l’app a la pantalla d’inici i obre-la des d’allà.",
  unconfigured: "Els recordatoris encara no estan disponibles en aquest servidor.",
  blocked: "Els avisos estan bloquejats al navegador. Permet les notificacions d’aquesta web a la configuració i torna aquí.",
};

/** Opt-in reminders for the daily log, on this device only. Independent from the other Perfil blocks. */
export default function Reminders({ userId, timezone }: { userId: string; timezone: string }) {
  const [status, setStatus] = useState<ReminderStatus | null>(null);
  const [device, setDevice] = useState<DeviceState | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const working = useRef(false);
  const focusHelp = useRef(false);
  // The button disappears when the permission is denied: keep the keyboard on the explanation.
  const help = useCallback((node: HTMLParagraphElement | null) => {
    if (node && focusHelp.current) {
      focusHelp.current = false;
      node.focus();
    }
  }, []);

  const load = useCallback(async () => {
    if (working.current) return;
    try {
      const next = await readReminders(userId);
      if (working.current) return;
      setStatus(next.status);
      setDevice(next.device);
      setError("");
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }, [userId]);

  // The permission can change in the browser settings while the app stays open.
  useEffect(() => {
    void load();
    const visible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", visible);
    return () => document.removeEventListener("visibilitychange", visible);
  }, [load, timezone]);

  async function toggle() {
    if (!status?.public_key || busy) return;
    working.current = true;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      if (device === "on") {
        await disableReminders(status);
        setDevice("off");
        setNotice("Recordatoris desactivats en aquest dispositiu.");
      } else {
        setStatus(await enableReminders(status));
        setDevice("on");
        setNotice("Fet! T’avisarem en aquest dispositiu.");
      }
    } catch (failure) {
      if (failure instanceof PermissionDenied) {
        if (Notification.permission === "denied") {
          focusHelp.current = true;
          setDevice("blocked");
        } else setNotice("No has donat permís. Pots activar els recordatoris quan vulguis.");
      } else setError(errorMessage(failure));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  const on = device === "on";
  const Icon = on ? BellRing : device === "off" || device === null ? Bell : BellOff;

  return (
    <section className={`reminders${on ? " reminders-on" : ""}`} aria-labelledby="reminders-title" aria-busy={busy}
      data-testid="reminders" data-state={device ?? "loading"}>
      <div className="reminders-head">
        <span className="reminders-icon" aria-hidden="true"><Icon size={24} /></span>
        <div>
          <h2 id="reminders-title">Recordatoris del registre</h2>
          <p className="reminders-state">{on ? "Activats en aquest dispositiu" : device === "off" ? "Desactivats en aquest dispositiu" : device ? "No disponibles ara mateix" : "Comprovant…"}</p>
        </div>
      </div>
      <p>T’avisem si encara no has completat el registre del dia. Quan el completes, ja no t’avisem més fins l’endemà.</p>
      {status && (
        <>
          <ul className="reminders-slots" aria-label="Hores dels avisos">
            {status.slots.map((slot) => <li key={slot}><time dateTime={slot}>{slot}</time></li>)}
          </ul>
          <p className="note">Hora de {timezone.split("/").pop()!.replaceAll("_", " ")}, segons la zona horària del teu perfil.</p>
        </>
      )}
      {device && HELP[device] && <p className="reminders-help" ref={help} tabIndex={-1} data-testid="reminders-help">{HELP[device]}</p>}
      {(on || device === "off") && (
        <Button variant={on ? "secondary" : "primary"} className="btn-block" aria-disabled={busy} data-testid="reminders-toggle" onClick={() => void toggle()}>
          {on ? <BellOff size={20} aria-hidden="true" /> : <Bell size={20} aria-hidden="true" />}
          {busy ? "Un moment…" : on ? "Desactiva els recordatoris" : "Activa els recordatoris"}
        </Button>
      )}
      <p className="note">L’avís no mostra cap dada de salut. En tancar la sessió, deixes de rebre’ls.</p>
      <p role="status" className="reminders-notice" data-testid="reminders-notice">{notice}</p>
      {error && (
        <div role="alert" className="reminders-help">
          <p>{error}</p>
          {!status && <Button variant="secondary" onClick={() => void load()}>Torna-ho a provar</Button>}
        </div>
      )}
    </section>
  );
}

import { Bell, BellOff, BellRing } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "../../api";
import { Button } from "../../ui";
import { PermissionDenied, disableReminders, enableReminders, readReminders, savePreferences, sendTest, unsupportedReason } from "./push";
import type { DeviceState, ReminderStatus } from "./push";
import "./reminders.css";

const HELP: Partial<Record<DeviceState, string>> = {
  unconfigured: "Els avisos encara no estan disponibles en aquest servidor.",
  blocked: "Els avisos estan bloquejats. Permet les notificacions de Demà, millor a la configuració del navegador o del telèfon i torna aquí.",
};
const UNSUPPORTED = {
  "android-app": "L’app d’Android encara no pot rebre avisos. Obre Demà, millor al Chrome del telèfon, afegeix-la a la pantalla d’inici i activa’ls des d’allà.",
  "ios-tab": "A l’iPhone o l’iPad, afegeix primer l’app a la pantalla d’inici i obre-la des d’allà per activar els avisos.",
  browser: "Aquest navegador no pot rebre avisos. Prova-ho amb una versió actual de Chrome, Edge, Firefox o Safari.",
};
const helpFor = (device: DeviceState) => (device === "unsupported" ? UNSUPPORTED[unsupportedReason()] : HELP[device]);

const DEVICE_TIPS = "Si no el veus, mira que el telèfon no estigui en «No molesteu», que el navegador tingui permís per mostrar notificacions i que l’estalvi de bateria no l’aturi.";

function testResult(test: ReminderStatus["test"]) {
  if (test?.state === "sent") return { good: true, text: `Prova enviada. T’ha d’arribar d’aquí a uns segons. ${DEVICE_TIPS}` };
  if (!test || test.reason === "timeout" || test.state !== "failed") return { good: false, text: "El servidor no ha enviat la prova a temps. Torna-ho a provar més tard." };
  if (test.reason === "http_404" || test.reason === "http_410") return { good: false, text: "Aquest dispositiu havia deixat de rebre avisos. Torna’ls a activar." };
  if (test.reason === "http_401" || test.reason === "http_403") return { good: false, text: "El servei d’avisos no accepta la configuració del servidor. Avisa l’equip de Demà, millor." };
  return { good: false, text: "El servei d’avisos no ha acceptat la prova. Torna-ho a provar d’aquí a una estona." };
}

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

  async function choose(checkin: boolean, messages: boolean) {
    if (!status || busy) return;
    working.current = true;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      setStatus(await savePreferences(status, checkin, messages));
      setNotice("Preferències desades.");
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  async function test() {
    if (!status || busy) return;
    working.current = true;
    setBusy(true);
    setNotice("Enviant una prova…");
    setError("");
    try {
      const next = await sendTest(status);
      const result = testResult(next.active ? next.test : { state: "failed", reason: "http_410" });
      setNotice(result.good ? result.text : "");
      if (!result.good) setError(result.text);
      if (next.active) setStatus(next);
      else {
        // The push service no longer knows this device: leave both sides off, ready to turn on again.
        const clean = await readReminders(userId);
        setStatus(clean.status);
        setDevice(clean.device);
      }
    } catch (failure) {
      setNotice("");
      setError(errorMessage(failure));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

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
        setNotice("Avisos desactivats en aquest dispositiu.");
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
        } else setNotice("No has donat permís. Pots activar els avisos quan vulguis.");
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
          <h2 id="reminders-title">Avisos</h2>
          <p className="reminders-state">{on ? "Activats en aquest dispositiu" : device === "off" ? "Desactivats en aquest dispositiu" : device ? "No disponibles ara mateix" : "Comprovant…"}</p>
        </div>
      </div>
      <p>T’avisem si encara no has completat el registre del dia i quan un professional associat t’envia un missatge. Del fòrum no t’avisem mai.</p>
      {status && (
        <>
          <ul className="reminders-slots" aria-label="Hores dels avisos">
            {status.slots.map((slot) => <li key={slot}><time dateTime={slot}>{slot}</time></li>)}
          </ul>
          <p className="note">Hora de {timezone.split("/").pop()!.replaceAll("_", " ")}, segons la zona horària del teu perfil.</p>
        </>
      )}
      {on && status && (
        <fieldset className="reminders-choices" disabled={busy}>
          <legend>Què vols rebre?</legend>
          <label><input type="checkbox" checked={status.checkin} data-testid="reminders-checkin" onChange={(event) => void choose(event.target.checked, status.messages)} />Recordatoris del registre</label>
          <label><input type="checkbox" checked={status.messages} data-testid="reminders-messages" onChange={(event) => void choose(status.checkin, event.target.checked)} />Missatges dels professionals</label>
        </fieldset>
      )}
      {on && status && !status.scheduler_alive && (
        <p className="reminders-help" data-testid="reminders-stopped">El servidor no està enviant avisos ara mateix. Els tens activats i tornaran quan es recuperi.</p>
      )}
      {device && helpFor(device) && <p className="reminders-help" ref={help} tabIndex={-1} data-testid="reminders-help">{helpFor(device)}</p>}
      {(on || device === "off") && (
        <Button variant={on ? "secondary" : "primary"} className="btn-block" aria-disabled={busy} data-testid="reminders-toggle" onClick={() => void toggle()}>
          {on ? <BellOff size={20} aria-hidden="true" /> : <Bell size={20} aria-hidden="true" />}
          {busy ? "Un moment…" : on ? "Desactiva els avisos" : "Activa els avisos"}
        </Button>
      )}
      {on && <Button variant="ghost" className="btn-block" aria-disabled={busy} data-testid="reminders-test" onClick={() => void test()}>Envia’m un avís de prova</Button>}
      <p className="note">L’avís no mostra cap dada de salut, ni qui t’escriu ni què diu. En tancar la sessió, deixes de rebre’ls.</p>
      <p role="status" className="reminders-notice" data-testid="reminders-notice">{notice}</p>
      {error && (
        <div role="alert" className="reminders-help" data-testid="reminders-error">
          <p>{error}</p>
          {!status && <Button variant="secondary" onClick={() => void load()}>Torna-ho a provar</Button>}
        </div>
      )}
    </section>
  );
}

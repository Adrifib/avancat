import { useEffect, useState } from "react";
import { api, errorMessage, write } from "../api";
import { approximateLocation } from "../location";
import type { CatalogItem, Session } from "../types";
import { Button, ErrorState } from "../ui";

const sensitivity = ["Gens", "Una mica", "Bastant", "Molt"];
// Sleep has its own question (typical_sleep).
const USUAL_IDS = ["fatigue", "activity", "stress", "mood"];

export default function Onboarding({ session, onSession, onDone }: { session: Session; onSession: (session: Session) => void; onDone: () => void }) {
  const [step, setStep] = useState<"consent" | "survey">(session.consents.health ? "survey" : "consent");
  const [consents, setConsents] = useState({ health: session.consents.health, weather: session.consents.weather, research: session.consents.research });
  const [answers, setAnswers] = useState({
    diagnosis: session.profile.diagnosis ?? "",
    heat_sensitivity: session.profile.heat_sensitivity ?? null as number | null,
    cold_sensitivity: session.profile.cold_sensitivity ?? null as number | null,
    typical_sleep: session.profile.typical_sleep ?? null as number | null,
    prior_frequency: session.profile.prior_frequency ?? "",
    city: session.profile.location?.city ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [usual, setUsual] = useState<Record<string, number | null>>({ ...(session.profile.baseline ?? {}) });
  const [gps, setGps] = useState(session.profile.location?.mode === "gps" ? session.profile.location : null);

  useEffect(() => {
    if (step !== "survey") return;
    const controller = new AbortController();
    // Optional questions: without the catalog they are simply not shown.
    api<CatalogItem[]>("/catalog", { signal: controller.signal }).then(
      (items) => { if (!controller.signal.aborted) setCatalog(items); },
      () => {},
    );
    return () => controller.abort();
  }, [step]);

  async function useLocation() {
    setBusy(true);
    setError(null);
    try {
      setGps(await approximateLocation());
      setAnswers((current) => ({ ...current, city: "" }));
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  async function saveConsents() {
    setBusy(true);
    setError(null);
    try {
      const next = await write<Session>("/consents", consents);
      onSession(next);
      if (next.consents.health) setStep("survey");
      else onDone();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  async function finish(skip: boolean) {
    setBusy(true);
    setError(null);
    const { consents: _ignored, ...current } = session.profile as typeof session.profile & { consents?: unknown };
    const profile = { ...current, complete: true };
    if (!skip) {
      Object.assign(profile, {
        diagnosis: answers.diagnosis || null,
        heat_sensitivity: answers.heat_sensitivity,
        cold_sensitivity: answers.cold_sensitivity,
        typical_sleep: answers.typical_sleep,
        prior_frequency: answers.prior_frequency || null,
        baseline: Object.fromEntries(Object.entries(usual).filter(([, value]) => value !== null)),
        location: !consents.weather ? null : gps ?? (answers.city ? { mode: "city", city: answers.city } : null),
      });
    }
    try {
      onSession(await write<Session>("/profile", profile));
      onDone();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  const scale = (key: "heat_sensitivity" | "cold_sensitivity", label: string) => (
    <fieldset className="choice">
      <legend>{label}</legend>
      <div className="chips">
        {sensitivity.map((text, value) => (
          <button key={value} type="button" className={`chip ${answers[key] === value ? "chip-on" : ""}`} aria-pressed={answers[key] === value}
            onClick={() => setAnswers({ ...answers, [key]: answers[key] === value ? null : value })}>{text}</button>
        ))}
      </div>
    </fieldset>
  );

  return (
    <main className="onboarding"><div className="onboarding-inner">
      {error && <ErrorState message={error} />}
      {step === "consent" ? (
        <section className="stack">
          <h1>Els teus permisos</h1>
          <p className="lead">Cada permís és independent i el pots canviar quan vulguis des de Perfil.</p>
          <label className="toggle">
            <input type="checkbox" checked={consents.health} onChange={(event) => setConsents({ ...consents, health: event.target.checked })} />
            <span><strong>Dades de salut</strong> (necessari per al diari, la predicció i el cost ocult).</span>
          </label>
          <label className="toggle">
            <input type="checkbox" checked={consents.weather} onChange={(event) => setConsents({ ...consents, weather: event.target.checked })} />
            <span><strong>Meteorologia</strong> (opcional): fa servir una ubicació aproximada.</span>
          </label>
          <label className="toggle">
            <input type="checkbox" checked={consents.research} onChange={(event) => setConsents({ ...consents, research: event.target.checked })} />
            <span><strong>Recerca futura</strong> (opcional): només registra la teva preferència.</span>
          </label>
          <Button disabled={busy} onClick={saveConsents}>Continua</Button>
          {!consents.health && <p className="note">Sense el permís de salut només podràs fer servir Perfil.</p>}
        </section>
      ) : (
        <section className="stack">
          <h1>Unes preguntes ràpides</h1>
          <p className="lead">Opcionals. Ajuden a ajustar la referència inicial.</p>
          <label className="field">Tipus d’esclerosi múltiple
            <select aria-label="Tipus d’esclerosi múltiple" value={answers.diagnosis} onChange={(event) => setAnswers({ ...answers, diagnosis: event.target.value })}>
              <option value="">Prefereixo no dir-ho</option>
              <option value="rrms">Remitent-recurrent</option>
              <option value="spms">Secundària progressiva</option>
              <option value="ppms">Primària progressiva</option>
              <option value="unknown">No ho sé</option>
            </select>
          </label>
          {scale("heat_sensitivity", "La calor t’afecta?")}
          {scale("cold_sensitivity", "El fred t’afecta?")}
          <label className="field">Com dorms normalment?
            <select aria-label="Com dorms normalment?" value={answers.typical_sleep ?? ""} onChange={(event) => setAnswers({ ...answers, typical_sleep: event.target.value === "" ? null : Number(event.target.value) })}>
              <option value="">Sense resposta</option>
              <option value="0">Molt malament</option><option value="1">Malament</option><option value="2">Bé</option><option value="3">Molt bé</option>
            </select>
          </label>
          <label className="field">Amb quina freqüència notes empitjoraments?
            <select aria-label="Amb quina freqüència notes empitjoraments?" value={answers.prior_frequency} onChange={(event) => setAnswers({ ...answers, prior_frequency: event.target.value })}>
              <option value="">Sense resposta</option>
              <option value="never">Mai</option><option value="rare">Rarament</option><option value="monthly">Cada mes</option><option value="weekly">Cada setmana</option><option value="unknown">No ho sé</option>
            </select>
          </label>
          {catalog.length > 0 && (
            <fieldset className="choice stack" data-testid="onboarding-usual">
              <legend>Com és un dia normal per a tu?</legend>
              <p className="note" style={{ margin: 0 }}>Si ara passes una mala ratxa, respon pensant en els teus dies habituals: així la previsió no pren el que és dolent com a normal.</p>
              {catalog.filter((item) => USUAL_IDS.includes(item.id)).map((item) => (
                <label key={item.id} className="field">{item.label} en un dia normal
                  <select aria-label={`${item.label} en un dia normal`} value={usual[item.id] ?? ""}
                    onChange={(event) => setUsual({ ...usual, [item.id]: event.target.value === "" ? null : Number(event.target.value) })}>
                    <option value="">Sense resposta</option>
                    {item.options.map((option, index) => <option key={index} value={index}>{option}</option>)}
                  </select>
                </label>
              ))}
            </fieldset>
          )}
          {consents.weather && (
            <label className="field">Ciutat per a la meteorologia
              <select aria-label="Ciutat per a la meteorologia" value={answers.city} onChange={(event) => { setGps(null); setAnswers({ ...answers, city: event.target.value }); }}>
                <option value="">Cap</option>
                {["Barcelona", "Girona", "Lleida", "Tarragona"].map((city) => <option key={city}>{city}</option>)}
              </select>
            </label>
          )}
          {consents.weather && (
            <>
              <Button variant="ghost" disabled={busy} onClick={useLocation}>Usa la meva ubicació aproximada</Button>
              {gps && <p className="note" role="status" style={{ margin: 0 }}>Farem servir la teva ubicació aproximada (uns 10 km).</p>}
            </>
          )}
          <Button disabled={busy} onClick={() => finish(false)}>Desa i comença</Button>
          <Button variant="ghost" disabled={busy} onClick={() => finish(true)}>Salta les preguntes</Button>
        </section>
      )}
    </div></main>
  );
}

import { useState } from "react";
import { errorMessage, write } from "../api";
import type { Session } from "../types";
import { Button, ErrorState } from "../ui";

const sensitivity = ["Gens", "Una mica", "Bastant", "Molt"];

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
        location: consents.weather && answers.city ? { mode: "city", city: answers.city } : null,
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
          {consents.weather && (
            <label className="field">Ciutat per a la meteorologia
              <select aria-label="Ciutat per a la meteorologia" value={answers.city} onChange={(event) => setAnswers({ ...answers, city: event.target.value })}>
                <option value="">Cap</option>
                {["Barcelona", "Girona", "Lleida", "Tarragona"].map((city) => <option key={city}>{city}</option>)}
              </select>
            </label>
          )}
          <Button disabled={busy} onClick={() => finish(false)}>Desa i comença</Button>
          <Button variant="ghost" disabled={busy} onClick={() => finish(true)}>Salta les preguntes</Button>
        </section>
      )}
    </div></main>
  );
}

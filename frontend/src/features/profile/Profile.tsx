import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { ApiError, api, errorMessage, write } from "../../api";
import type { Consent, Journal, Session } from "../../types";
import "./Profile.css";

const cities = ["Barcelona", "Girona", "Lleida", "Tarragona"];
const consentLabels = {
  health: "Tractament de dades de salut",
  weather: "Ús de la ubicació per a la meteorologia",
  research: "Ús de dades per a la recerca",
};

export default function Profile({ session, onSessionChange }: {
  session: Session;
  onSessionChange: (session: Session | null) => void;
}) {
  const { user, profile, consents } = session;
  const signOut = useCallback(() => onSessionChange(null), [onSessionChange]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ message: string; retry: () => void } | null>(null);
  const [notice, setNotice] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setFailure(null);
    setNotice("");
    try {
      await action();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        onSessionChange(null);
      } else {
        setFailure({ message: errorMessage(error), retry: () => void run(action) });
      }
    } finally {
      setBusy(false);
    }
  }

  function savePreferences(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const timezone = String(fields.get("timezone")).trim();
    const city = fields.get("city");
    const location = city === "gps"
      ? profile.location
      : typeof city === "string" && cities.includes(city)
        ? { mode: "city" as const, city }
        : null;
    void run(async () => {
      onSessionChange(await write<Session>("/profile", { ...profile, timezone, location }));
      setNotice("Preferències desades.");
    });
  }

  function changeConsent(key: keyof Consent, enabled: boolean) {
    const { health, weather, research } = consents;
    void run(async () => {
      onSessionChange(await write<Session>("/consents", { health, weather, research, [key]: enabled }));
      setNotice("Consentiment actualitzat.");
    });
  }

  function downloadExport() {
    void run(async () => {
      const data = await api<unknown>("/export", { cache: "no-store" });
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "dema-millor.json";
      document.body.append(link);
      try {
        link.click();
      } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    });
  }

  function endSession(removeAccount: boolean) {
    void run(async () => {
      await api(removeAccount ? "/auth/account" : "/auth/logout", {
        method: removeAccount ? "DELETE" : "POST",
      });
      onSessionChange(null);
    });
  }

  const savedLocation = profile.location?.mode === "gps" ? "gps" : profile.location?.city ?? "";

  return (
    <section className="profile-layout" aria-labelledby="profile-title" aria-busy={busy}>
      <h1 id="profile-title">Perfil</h1>
      <section className="profile-section" aria-labelledby="profile-identity">
        <h2 id="profile-identity">El teu compte</h2>
        <dl className="profile-details">
          <dt>Nom</dt><dd>{user.name}</dd>
          <dt>Àlies</dt><dd>{user.alias}</dd>
          <dt>Tipus de compte</dt><dd>{user.demo ? "Demostració" : "Personal"}</dd>
        </dl>
      </section>

      {consents.health && <Streak key={user.id} today={session.today} onUnauthorized={signOut} />}

      <section className="profile-section" aria-labelledby="profile-preferences">
        <h2 id="profile-preferences">Preferències</h2>
        {consents.health ? (
          <form
            key={JSON.stringify([user.id, profile.timezone, consents.weather, savedLocation])}
            onSubmit={savePreferences}
          >
            <fieldset className="profile-fields" disabled={busy}>
              <label className="profile-field">
                Zona horària (IANA)
                <input name="timezone" defaultValue={profile.timezone} required maxLength={100} />
              </label>
              {consents.weather && (
                <label className="profile-field">
                  Ciutat per a la meteorologia
                  <select name="city" aria-label="Ciutat per a la meteorologia" defaultValue={savedLocation}>
                    <option value="">Sense ubicació</option>
                    {savedLocation === "gps" && <option value="gps">Ubicació aproximada desada</option>}
                    {cities.map((city) => <option key={city}>{city}</option>)}
                  </select>
                </label>
              )}
              <button className="profile-button" data-testid="profile-prefs-save">Desa les preferències</button>
            </fieldset>
          </form>
        ) : <p>Zona horària: {profile.timezone}. Activa el consentiment de salut per editar les preferències.</p>}
      </section>

      <section className="profile-section" aria-labelledby="profile-consents">
        <h2 id="profile-consents">Consentiments</h2>
        <fieldset className="profile-fields" aria-labelledby="profile-consents" disabled={busy}>
          {(Object.keys(consentLabels) as (keyof Consent)[]).map((key) => (
            <label key={key} className="profile-check">
              <input
                type="checkbox"
                checked={consents[key]}
                data-testid={key === "health" ? "profile-health-toggle" : undefined}
                onChange={(event) => changeConsent(key, event.currentTarget.checked)}
              />
              {consentLabels[key]}
            </label>
          ))}
        </fieldset>
      </section>

      <section className="profile-section" aria-labelledby="profile-data">
        <h2 id="profile-data">Dades i sessió</h2>
        <div className="profile-actions">
          <button type="button" className="profile-button" disabled={busy} data-testid="profile-export" onClick={downloadExport}>
            Exporta les dades (JSON)
          </button>
          <button type="button" className="profile-button" disabled={busy} data-testid="profile-logout" onClick={() => endSession(false)}>
            Tanca la sessió
          </button>
          {!confirmDelete && (
            <button type="button" className="profile-button profile-danger" disabled={busy} onClick={() => setConfirmDelete(true)}>
              Suprimeix el compte
            </button>
          )}
        </div>
        {confirmDelete && (
          <div className="profile-confirm" role="group" aria-labelledby="profile-delete-message">
            <p id="profile-delete-message">Vols suprimir definitivament el compte i totes les seves dades?</p>
            <div className="profile-actions">
              <button type="button" className="profile-button" disabled={busy} onClick={() => { setConfirmDelete(false); setFailure(null); }}>
                Cancel·la
              </button>
              <button type="button" className="profile-button profile-danger" disabled={busy} onClick={() => endSession(true)}>
                Suprimeix definitivament
              </button>
            </div>
          </div>
        )}
      </section>

      {busy && <p role="status">Processant…</p>}
      {notice && <p role="status">{notice}</p>}
      {failure && (
        <div role="alert">
          <p>{failure.message}</p>
          <button type="button" className="profile-button" onClick={failure.retry}>Torna-ho a provar</button>
        </div>
      )}
    </section>
  );
}

function Streak({ today, onUnauthorized }: { today: string; onUnauthorized: () => void }) {
  const [attempt, setAttempt] = useState(0);
  const [streak, setStreak] = useState<Journal["streak"] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    api<Journal>("/daily", { signal: controller.signal }).then(
      (journal) => { if (!controller.signal.aborted) setStreak(journal.streak); },
      (failure: unknown) => {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) onUnauthorized();
        else setError(errorMessage(failure));
      },
    );
    return () => controller.abort();
    // A new local date (e.g. after changing the time zone) changes the streak.
  }, [attempt, today, onUnauthorized]);

  return (
    <section className="profile-section" aria-labelledby="profile-streak-title" data-testid="profile-streak">
      <h2 id="profile-streak-title">Ratxa de registres</h2>
      {streak ? (
        <dl className="profile-details">
          <dt>Actual</dt><dd>{streak.current} dies</dd>
          <dt>Més llarga</dt><dd>{streak.best} dies</dd>
        </dl>
      ) : error ? (
        <div role="alert">
          <p>{error}</p>
          <button type="button" className="profile-button" onClick={() => { setError(""); setAttempt(attempt + 1); }}>
            Torna-ho a provar
          </button>
        </div>
      ) : <p role="status">Carregant la ratxa…</p>}
    </section>
  );
}

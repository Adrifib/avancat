import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { ApiError, api, errorMessage, write } from "../../api";
import type { CatalogItem, Consent, Journal, Session } from "../../types";
import CommunityProfile from "./CommunityProfile";
import { approximateLocation } from "../../location";
import { diseaseLabel, diseaseOf, useDiseases } from "../../diseases";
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
  const diseases = useDiseases();
  const disease = diseaseOf(profile);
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

  function saveApproximateLocation() {
    void run(async () => {
      const location = await approximateLocation();
      onSessionChange(await write<Session>("/profile", { ...profile, location }));
      setNotice("Ubicació aproximada desada.");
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
          {disease && (<><dt>Malaltia</dt>
            <dd data-testid="profile-disease">{diseaseLabel(disease, diseases)} <small>· triada a l’inici, no es pot canviar</small></dd></>)}
        </dl>
      </section>

      <CommunityProfile key={user.id} />

      {consents.health && <Streak key={user.id} today={session.today} onUnauthorized={signOut} />}

      {consents.health && (
        <Personal key={JSON.stringify([user.id, profile.favorites, profile.baseline])} session={session}
          onSaved={(next) => { onSessionChange(next); setNotice("Símptomes i referència desats."); }} />
      )}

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
              {consents.weather && (
                <button type="button" className="profile-button" data-testid="profile-location-gps" onClick={saveApproximateLocation}>
                  Usa la meva ubicació aproximada
                </button>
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
          <dt>Actual</dt><dd>{streak.current} {streak.current === 1 ? "dia" : "dies"}</dd>
          <dt>Més llarga</dt><dd>{streak.best} {streak.best === 1 ? "dia" : "dies"}</dd>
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

const BASELINE_IDS = ["fatigue", "sleep_quality", "activity", "stress", "mood"];

function Personal({ session, onSaved }: { session: Session; onSaved: (session: Session) => void }) {
  const { profile } = session;
  const [catalog, setCatalog] = useState<CatalogItem[] | null>(null);
  const [favorites, setFavorites] = useState<string[]>(profile.favorites ?? []);
  const [baseline, setBaseline] = useState<Record<string, number | null>>({ ...(profile.baseline ?? {}) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    api<CatalogItem[]>("/catalog", { signal: controller.signal }).then(
      (items) => { if (!controller.signal.aborted) setCatalog(items); },
      (failure: unknown) => { if (!controller.signal.aborted) setError(errorMessage(failure)); },
    );
    return () => controller.abort();
  }, []);

  const symptoms = catalog?.filter((item) => item.category === "symptom" && item.id !== "fatigue") ?? [];
  const reference = (catalog ?? []).filter((item) => [...BASELINE_IDS, ...favorites].includes(item.id) && item.kind === "ordinal");

  function toggle(id: string) {
    setFavorites((current) => current.includes(id) ? current.filter((value) => value !== id) : current.length < 2 ? [...current, id] : current);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const kept = Object.fromEntries(Object.entries(baseline).filter(([id]) => reference.some((item) => item.id === id)));
    try {
      onSaved(await write<Session>("/profile", { ...profile, favorites, baseline: kept }));
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="profile-section" aria-labelledby="profile-personal">
      <h2 id="profile-personal">Símptomes favorits i referència</h2>
      {!catalog && !error && <p role="status">Carregant el catàleg…</p>}
      {error && <p role="alert">{error}</p>}
      {catalog && (
        <form onSubmit={save} className="profile-fields">
          <fieldset className="profile-field">
            <legend>Fins a 2 símptomes per afegir al registre diari</legend>
            {symptoms.map((item) => (
              <label key={item.id} className="profile-check">
                <input type="checkbox" checked={favorites.includes(item.id)}
                  disabled={!favorites.includes(item.id) && favorites.length >= 2} onChange={() => toggle(item.id)} />
                {item.label}
              </label>
            ))}
          </fieldset>
          <p data-testid="profile-reference-note">{diseaseOf(profile) === "ms" || !diseaseOf(profile)
            ? "Com et trobes en un dia habitual? La predicció compara cada registre amb aquesta referència."
            : "Com et trobes en un dia habitual? Queda com a referència al teu perfil; l’índex de tendència no la fa servir, només compara els registres del teu diari."}</p>
          {reference.map((item) => (
            <label key={item.id} className="profile-field">
              {item.label} (habitual)
              <select aria-label={`${item.label} (habitual)`} value={baseline[item.id] ?? ""}
                onChange={(event) => setBaseline({ ...baseline, [item.id]: event.target.value === "" ? null : Number(event.target.value) })}>
                <option value="">Sense resposta</option>
                {item.options.map((option, index) => <option key={index} value={index}>{index} · {option}</option>)}
              </select>
            </label>
          ))}
          <button type="submit" className="profile-button" disabled={busy} data-testid="profile-personal-save">
            Desa els símptomes i la referència
          </button>
        </form>
      )}
    </section>
  );
}

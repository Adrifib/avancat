import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { api, errorMessage, write } from "../api";
import { formatDateTime, fromLocalInput, localDateTimeInput } from "../format";
import type { CatalogItem, Episode, EpisodeInput, EpisodeTypeSource, ReportedEpisodeType, SymptomChange } from "../types";
import { Button, Dialog, Empty, ErrorState, Field, Loading } from "../ui";
import { useLoad } from "../ui/useLoad";

const blank = (): EpisodeInput => ({
  start_at: new Date().toISOString(), end_at: null, symptoms: [], intensity: 1, impact: 0,
  infection: null, classification: "self_reported", notes: "",
});

const SYMPTOM_CHANGES: Record<SymptomChange, string> = {
  new: "Símptomes nous",
  usual_worse: "Símptomes habituals més intensos",
  unknown: "No ho sé",
};
const REPORTED_TYPES: Record<ReportedEpisodeType, string> = {
  relapse: "Brot (recaiguda)",
  pseudo: "Pseudobrot",
  fatigue: "Fluctuació de fatiga",
  other: "Altres",
};
const TYPE_SOURCES: Record<EpisodeTypeSource, string> = {
  suspected: "Sospita pròpia",
  self_reported: "Descripció pròpia",
  clinician_reported: "Valoració d’un professional que he rebut",
};
const REGISTER_BUTTON_ID = "episode-register";

async function supportsEpisodeReports(signal: AbortSignal) {
  // The forecast and episode endpoints can be upgraded independently.
  const response = await fetch("/api/openapi.json", { signal, cache: "no-store" });
  if (!response.ok) return false;
  const schema = await response.json() as {
    components?: { schemas?: { EpisodeInput?: { properties?: Record<string, unknown> } } };
  };
  const fields = schema.components?.schemas?.EpisodeInput?.properties ?? {};
  return ["reported_type", "type_source", "symptom_change"].every(field => field in fields);
}

export default function Episodes({ catalog, timezone, onClose }: {
  catalog: CatalogItem[]; timezone: string; onClose: () => void;
}) {
  const { data, error, loading, reload } = useLoad(signal => api<Episode[]>("/episodes", { signal }));
  const { data: reportsAvailable } = useLoad(supportsEpisodeReports);
  const [editing, setEditing] = useState<{ id: string | null; value: EpisodeInput } | null>(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const sending = useRef(false);
  const returnFocusTo = useRef<string | null>(null);
  const isEditing = editing !== null;
  const symptoms = catalog.filter(item => item.category === "symptom" || editing?.value.symptoms.includes(item.id));
  const label = (id: string) => catalog.find((item) => item.id === id)?.label ?? id;

  useEffect(() => {
    if (isEditing || busy || !returnFocusTo.current) return;
    const opener = document.getElementById(returnFocusTo.current);
    returnFocusTo.current = null;
    (opener ?? document.getElementById(REGISTER_BUTTON_ID))?.focus();
  }, [isEditing, busy]);

  async function run(action: () => Promise<void>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setFormError(null);
    setNotice("");
    try {
      await action();
    } catch (failure) {
      setFormError(errorMessage(failure));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    const form = new FormData(event.currentTarget);
    const start = String(form.get("start"));
    const end = String(form.get("end"));
    const previous = editing.value;

    void run(async () => {
      const startAt = start === toInput(previous.start_at) ? previous.start_at : fromLocalInput(start, timezone);
      const endAt = !end ? null : end === toInput(previous.end_at) ? previous.end_at : fromLocalInput(end, timezone);
      if (!startAt || (end && !endAt)) throw new Error("Revisa les hores. Algunes hores no existeixen el dia del canvi d’horari.");
      if (endAt && Date.parse(endAt) < Date.parse(startAt)) throw new Error("L’episodi ha d’acabar després d’haver començat.");
      await write<Episode>(editing.id ? `/episodes/${editing.id}` : "/episodes",
        { ...previous, start_at: startAt, end_at: endAt }, editing.id ? "PUT" : "POST");
      setEditing(null);
      setNotice("Episodi desat.");
      await reload();
    });
  }

  function remove(id: string) {
    void run(async () => {
      await api(`/episodes/${id}`, { method: "DELETE" });
      setConfirmDelete(null);
      setNotice("Episodi suprimit.");
      await reload();
    });
  }

  function edit(opener: HTMLButtonElement, episode?: Episode) {
    returnFocusTo.current = opener.id;
    setNotice("");
    setFormError(null);
    if (episode) {
      const {
        id, start_at, end_at, symptoms, intensity, impact, infection, classification, notes,
        symptom_change, reported_type, type_source,
      } = episode;
      setEditing({
        id,
        value: { start_at, end_at, symptoms, intensity, impact, infection, classification, notes, symptom_change, reported_type, type_source },
      });
    } else {
      setEditing({ id: null, value: blank() });
    }
  }

  const value = editing?.value;
  const showReports = reportsAvailable || value?.type_source !== undefined;
  const set = (patch: Partial<EpisodeInput>) => editing && setEditing({ ...editing, value: { ...editing.value, ...patch } });
  const toInput = (timestamp: string | null) => timestamp ? localDateTimeInput(new Date(timestamp), timezone) : "";

  return (
    <Dialog labelledBy="episodes-title" onClose={() => { if (!sending.current) onClose(); }}>
      <div className="sheet-body stack">
        <header className="sheet-head">
          <h2 id="episodes-title">Episodis</h2>
          <Button variant="ghost" disabled={busy} onClick={onClose} aria-label="Tanca">✕</Button>
        </header>
        <p className="note safety">Si l’episodi és important o persisteix, contacta amb el teu equip sanitari. En una emergència a Espanya, truca al <a href="tel:112">112</a>.</p>
        {value ? (
          <form className="stack" onSubmit={save}>
            <fieldset className="choice stack" disabled={busy}>
              <p className="note">Hora de la teva zona: {timezone}</p>
              <Field label="Inici" htmlFor="episode-start">
                <input id="episode-start" name="start" type="datetime-local" defaultValue={toInput(value.start_at)} autoFocus required />
              </Field>
              <Field label="Final (opcional)" htmlFor="episode-end">
                <input id="episode-end" name="end" type="datetime-local" defaultValue={toInput(value.end_at)} />
              </Field>
              <fieldset className="choice">
                <legend>Símptomes</legend>
                <div className="chips">
                  {symptoms.map((item) => {
                    const on = value.symptoms.includes(item.id);
                    return <button key={item.id} type="button" className={`chip ${on ? "chip-on" : ""}`} aria-pressed={on}
                      onClick={() => set({ symptoms: on ? value.symptoms.filter((id) => id !== item.id) : [...value.symptoms, item.id] })}>{item.label}</button>;
                  })}
                </div>
              </fieldset>
              <Field label="Intensitat" htmlFor="episode-intensity">
                <select id="episode-intensity" value={value.intensity} onChange={(event) => set({ intensity: Number(event.target.value) })}>
                  <option value={1}>1 · Lleu</option><option value={2}>2 · Moderada</option><option value={3}>3 · Intensa</option>
                </select>
              </Field>
              <Field label="Impacte en el dia" htmlFor="episode-impact">
                <select id="episode-impact" value={value.impact} onChange={(event) => set({ impact: Number(event.target.value) })}>
                  <option value={0}>0 · Cap</option><option value={1}>1 · Poc</option><option value={2}>2 · Bastant</option><option value={3}>3 · Molt</option>
                </select>
              </Field>
              <Field label="Febre o infecció" htmlFor="episode-infection">
                <select id="episode-infection" value={value.infection == null ? "" : String(value.infection)} onChange={(event) => set({ infection: event.target.value === "" ? null : event.target.value === "true" })}>
                  <option value="">No ho sé</option><option value="true">Sí</option><option value="false">No</option>
                </select>
              </Field>
              {showReports && (
                <>
                  <Field label="Canvi dels símptomes" htmlFor="episode-symptom-change">
                    <select id="episode-symptom-change" value={value.symptom_change ?? ""}
                      onChange={event => set({ symptom_change: (event.target.value as SymptomChange) || null })}>
                      <option value="">Sense resposta</option>
                      {Object.entries(SYMPTOM_CHANGES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                    </select>
                  </Field>
                  <fieldset className="choice stack">
                    <legend>Tipus d’episodi declarat (opcional)</legend>
                    <Field label="Tipus declarat" htmlFor="episode-reported-type">
                      <select id="episode-reported-type" value={value.reported_type ?? ""}
                        onChange={event => set({
                          reported_type: (event.target.value as ReportedEpisodeType) || null,
                          type_source: null,
                        })}>
                        <option value="">Sense tipus declarat</option>
                        {Object.entries(REPORTED_TYPES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                      </select>
                    </Field>
                    <Field label="Origen del tipus declarat" htmlFor="episode-type-source"
                      hint="Tria si és una sospita, una descripció teva o una valoració que t’ha comunicat un professional.">
                      <select id="episode-type-source" aria-describedby="episode-type-source-hint"
                        disabled={!value.reported_type} required={!!value.reported_type} value={value.type_source ?? ""}
                        onChange={event => set({ type_source: (event.target.value as EpisodeTypeSource) || null })}>
                        <option value="">Tria l’origen</option>
                        {Object.entries(TYPE_SOURCES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                      </select>
                    </Field>
                  </fieldset>
                </>
              )}
              <Field label="Tipus de registre" htmlFor="episode-classification">
                <select id="episode-classification" value={value.classification} onChange={(event) => set({ classification: event.target.value })}>
                  <option value="self_reported">Autodeclarat</option><option value="pending_review">Pendent de valorar amb l’equip sanitari</option>
                </select>
              </Field>
              <Field label="Notes" htmlFor="episode-notes">
                <textarea id="episode-notes" rows={3} maxLength={4000} value={value.notes} onChange={(event) => set({ notes: event.target.value })} />
              </Field>
            </fieldset>
            {formError && <ErrorState message={formError} />}
            <Button type="submit" disabled={busy}>{busy ? "Desant…" : "Desa l’episodi"}</Button>
            <Button variant="ghost" disabled={busy} onClick={() => { setEditing(null); setFormError(null); }}>Cancel·la</Button>
          </form>
        ) : (
          <>
            <Button id={REGISTER_BUTTON_ID} disabled={busy || !!confirmDelete}
              onClick={event => edit(event.currentTarget)}>Registra un episodi</Button>
            {notice && <p className="notice" role="status">{notice}</p>}
            {loading && !data && <Loading />}
            {error && <ErrorState message={error} onRetry={reload} />}
            {formError && <ErrorState message={formError} />}
            {data && (data.length === 0 ? <Empty>No hi ha episodis registrats.</Empty> : (
              <ul className="entries">
                {data.map((episode) => (
                  <li key={episode.id} className="entry">
                    <div className="entry-head">
                      <strong>{formatDateTime(episode.start_at, timezone)}</strong>
                      <div className="row">
                        <Button id={`episode-edit-${episode.id}`} variant="ghost" disabled={busy || !!confirmDelete}
                          onClick={event => edit(event.currentTarget, episode)}>Edita</Button>
                        <Button variant="danger" disabled={busy || !!confirmDelete} onClick={() => setConfirmDelete(episode.id)}>Esborra</Button>
                      </div>
                    </div>
                    <p className="muted">Intensitat {episode.intensity} · impacte {episode.impact}{episode.end_at ? ` · fins ${formatDateTime(episode.end_at, timezone)}` : ""}</p>
                    {episode.symptoms.length > 0 && <p>{episode.symptoms.map(label).join(", ")}</p>}
                    {episode.symptom_change && <p>{SYMPTOM_CHANGES[episode.symptom_change]}</p>}
                    {episode.reported_type && episode.type_source && (
                      <p data-testid={`episode-type-${episode.id}`}>
                        {REPORTED_TYPES[episode.reported_type]} · {TYPE_SOURCES[episode.type_source]}
                      </p>
                    )}
                    {episode.recorded_at && <p className="muted">Desat el {formatDateTime(episode.recorded_at, timezone)}</p>}
                    {episode.notes && <p className="muted">{episode.notes}</p>}
                    {confirmDelete === episode.id && (
                      <div className="stack" role="group" aria-label="Confirma la supressió de l’episodi">
                        <p>Vols suprimir aquest episodi?</p>
                        <div className="row">
                          <Button variant="secondary" disabled={busy} onClick={() => { setConfirmDelete(null); setFormError(null); }}>Cancel·la</Button>
                          <Button variant="danger" disabled={busy} onClick={() => remove(episode.id)}>Suprimeix l’episodi</Button>
                        </div>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            ))}
          </>
        )}
      </div>
    </Dialog>
  );
}

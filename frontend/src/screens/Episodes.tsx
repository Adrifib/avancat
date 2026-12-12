import { Plus, X } from "lucide-react";
import { useState } from "react";
import type { FormEvent } from "react";
import { api, errorMessage, write } from "../api";
import { formatDateTime, fromLocalInput, localDateTimeInput } from "../format";
import type { CatalogItem, Episode, EpisodeInput, ReportedType, SymptomChange, TypeSource } from "../types";
import { Button, Empty, ErrorState, Loading } from "../ui";
import { useLoad } from "../ui/useLoad";
import { useDialog } from "../ui/useDialog";

const blank = (): EpisodeInput => ({
  start_at: new Date().toISOString(), end_at: null, symptoms: [], intensity: 1, impact: 0,
  infection: null, classification: "self_reported", notes: "",
});

const CHANGES: Record<SymptomChange, string> = { new: "Símptomes nous", usual_worse: "Els habituals, però pitjor", unknown: "No ho sé" };
const TYPES: Record<ReportedType, string> = { relapse: "Brot (recaiguda)", pseudo: "Pseudobrot", fatigue: "Fluctuació de fatiga", other: "Un altre" };
const SOURCES: Record<TypeSource, string> = {
  suspected: "Ho sospito jo",
  self_reported: "És la meva descripció",
  clinician_reported: "M’ho ha dit un professional sanitari",
};

/** Only the input fields go back to the server (it rejects unknown ones such as id or timestamps).
 * Provenance travels only when set, so older rows and servers keep working. */
function payload(value: EpisodeInput): EpisodeInput {
  const { start_at, end_at, symptoms, intensity, impact, infection, classification, notes } = value;
  const body: EpisodeInput = { start_at, end_at, symptoms, intensity, impact, infection, classification, notes };
  if (value.symptom_change) body.symptom_change = value.symptom_change;
  if (value.reported_type && value.type_source) {
    body.reported_type = value.reported_type;
    body.type_source = value.type_source;
  }
  return body;
}

export default function Episodes({ catalog, onClose }: { catalog: CatalogItem[]; onClose: () => void }) {
  const { data, error, loading, reload } = useLoad(() => api<Episode[]>("/episodes"));
  const [editing, setEditing] = useState<{ id: string | null; value: EpisodeInput } | null>(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const dialog = useDialog<HTMLDivElement>(onClose);
  const symptoms = catalog.filter((item) => item.category === "symptom");
  const label = (id: string) => catalog.find((item) => item.id === id)?.label ?? id;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    if (Boolean(editing.value.reported_type) !== Boolean(editing.value.type_source)) {
      setFormError("Si indiques un tipus, digues també d’on ve (i al revés).");
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      await write<Episode>(editing.id ? `/episodes/${editing.id}` : "/episodes", payload(editing.value), editing.id ? "PUT" : "POST");
      setEditing(null);
      await reload();
    } catch (failure) {
      setFormError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setBusy(true);
    try {
      await api(`/episodes/${id}`, { method: "DELETE" });
      await reload();
    } catch (failure) {
      setFormError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  const value = editing?.value;
  const set = (patch: Partial<EpisodeInput>) => editing && setEditing({ ...editing, value: { ...editing.value, ...patch } });

  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="episodes-title" ref={dialog}>
      <div className="sheet-body stack">
        <header className="sheet-head">
          <h2 id="episodes-title" tabIndex={-1}>Episodis d’empitjorament</h2>
          <Button variant="ghost" className="btn-icon" onClick={onClose} aria-label="Tanca"><X size={22} aria-hidden="true" /></Button>
        </header>
        <p className="note safety">Si l’episodi és important o persisteix, contacta amb el teu equip sanitari. En una emergència a Espanya, truca al 112.</p>
        {value ? (
          <form className="stack" onSubmit={save}>
            <label className="field">Inici
              <input aria-label="Inici" type="datetime-local" value={localDateTimeInput(new Date(value.start_at))}
                onChange={(event) => set({ start_at: fromLocalInput(event.target.value) ?? value.start_at })} />
            </label>
            <label className="field">Final (opcional)
              <input aria-label="Final (opcional)" type="datetime-local" value={value.end_at ? localDateTimeInput(new Date(value.end_at)) : ""}
                onChange={(event) => set({ end_at: fromLocalInput(event.target.value) })} />
            </label>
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
            <label className="field">Intensitat
              <select aria-label="Intensitat" value={value.intensity} onChange={(event) => set({ intensity: Number(event.target.value) })}>
                <option value={1}>1 · Lleu</option><option value={2}>2 · Moderada</option><option value={3}>3 · Intensa</option>
              </select>
            </label>
            <label className="field">Impacte en el dia
              <select aria-label="Impacte en el dia" value={value.impact} onChange={(event) => set({ impact: Number(event.target.value) })}>
                <option value={0}>0 · Cap</option><option value={1}>1 · Poc</option><option value={2}>2 · Bastant</option><option value={3}>3 · Molt</option>
              </select>
            </label>
            <label className="field">Febre o infecció
              <select aria-label="Febre o infecció" value={value.infection == null ? "" : String(value.infection)} onChange={(event) => set({ infection: event.target.value === "" ? null : event.target.value === "true" })}>
                <option value="">No ho sé</option><option value="true">Sí</option><option value="false">No</option>
              </select>
            </label>
            <label className="field">Com l’identifiques
              <select aria-label="Com l’identifiques" value={value.classification} onChange={(event) => set({ classification: event.target.value })}>
                <option value="self_reported">Autodeclarat</option><option value="pending_review">Pendent de valorar amb l’equip sanitari</option>
              </select>
            </label>
            <label className="field">Canvi en els símptomes (opcional)
              <select aria-label="Canvi en els símptomes (opcional)" value={value.symptom_change ?? ""}
                onChange={(event) => set({ symptom_change: (event.target.value || null) as SymptomChange | null })}>
                <option value="">Sense resposta</option>
                {Object.entries(CHANGES).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
              </select>
            </label>
            <fieldset className="choice" data-testid="episode-provenance">
              <legend>Tipus d’episodi (opcional)</legend>
              <p className="muted" style={{ margin: 0 }}>Anota’l només si en tens una valoració o una sospita. Els símptomes no en determinen el tipus i l’app no en fa cap diagnòstic.</p>
              <label className="field">Tipus
                <select aria-label="Tipus d’episodi" value={value.reported_type ?? ""}
                  onChange={(event) => {
                    const next = (event.target.value || null) as ReportedType | null;
                    set(next ? { reported_type: next } : { reported_type: null, type_source: null });
                  }}>
                  <option value="">Sense tipus</option>
                  {Object.entries(TYPES).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
                </select>
              </label>
              {value.reported_type && (
                <label className="field">D’on ve aquest tipus
                  <select aria-label="D’on ve aquest tipus" value={value.type_source ?? ""}
                    onChange={(event) => set({ type_source: (event.target.value || null) as TypeSource | null })}>
                    <option value="">Tria’n l’origen</option>
                    {Object.entries(SOURCES).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
                  </select>
                </label>
              )}
            </fieldset>
            <label className="field">Notes
              <textarea aria-label="Notes" rows={3} maxLength={500} value={value.notes} onChange={(event) => set({ notes: event.target.value })} />
            </label>
            {formError && <ErrorState message={formError} />}
            <Button type="submit" disabled={busy}>Desa l’episodi</Button>
            <Button variant="ghost" onClick={() => setEditing(null)}>Cancel·la</Button>
          </form>
        ) : (
          <>
            <Button onClick={() => { setFormError(null); setEditing({ id: null, value: blank() }); }}><Plus size={20} aria-hidden="true" />Registra un episodi</Button>
            {loading && !data && <Loading />}
            {error && <ErrorState message={error} onRetry={reload} />}
            {formError && <ErrorState message={formError} />}
            {data && (data.length === 0 ? <Empty>No hi ha episodis registrats.</Empty> : (
              <ul className="entries">
                {data.map((episode) => (
                  <li key={episode.id} className="entry" data-testid={`episode-${episode.id}`}>
                    <div className="entry-head">
                      <strong>{formatDateTime(episode.start_at)}</strong>
                      <div className="row">
                        <Button variant="ghost" onClick={() => { setFormError(null); setEditing({ id: episode.id, value: payload(episode) }); }}>Edita</Button>
                        {confirming === episode.id ? (
                          <>
                            <Button variant="danger" disabled={busy} onClick={() => { setConfirming(null); void remove(episode.id); }}>Confirma l’eliminació</Button>
                            <Button variant="ghost" onClick={() => setConfirming(null)}>Cancel·la</Button>
                          </>
                        ) : <Button variant="danger" disabled={busy} onClick={() => setConfirming(episode.id)}>Esborra</Button>}
                      </div>
                    </div>
                    <p className="muted">Intensitat {episode.intensity} · impacte {episode.impact}{episode.end_at ? ` · fins ${formatDateTime(episode.end_at)}` : ""}</p>
                    {episode.symptoms.length > 0 && <p>{episode.symptoms.map(label).join(", ")}</p>}
                    {episode.reported_type && episode.type_source && (
                      <p className="muted" data-testid={`episode-type-${episode.id}`}>Tipus anotat: {TYPES[episode.reported_type]} · {SOURCES[episode.type_source].toLowerCase()}</p>
                    )}
                    {episode.symptom_change && <p className="muted">{CHANGES[episode.symptom_change]}</p>}
                    {episode.notes && <p className="muted">{episode.notes}</p>}
                  </li>
                ))}
              </ul>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

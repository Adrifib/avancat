import { BellRing, CheckCircle2, Plus, X } from "lucide-react";
import { useState } from "react";
import type { FormEvent } from "react";
import { api, errorMessage, write } from "../api";
import { formatDateTime, fromLocalInput, localDateTimeInput } from "../format";
import { eventWords, knownSigns, useDiseaseList } from "../diseases";
import type { DiseaseId } from "../diseases";
import type { CatalogItem, Episode, EpisodeInput, RelationDetail, ReportedType, SymptomChange, TypeSource } from "../types";
import { Button, Empty, ErrorState, Loading } from "../ui";
import { useBack } from "../ui/useBack";
import { useLoad } from "../ui/useLoad";
import { useDialog } from "../ui/useDialog";

const blank = (): EpisodeInput => ({
  start_at: new Date().toISOString(), end_at: null, symptoms: [], intensity: 1, impact: 0,
  infection: null, classification: "self_reported", notes: "",
});

const CHANGES: Record<SymptomChange, string> = { new: "Símptomes nous", usual_worse: "Els habituals, però pitjor", unknown: "No ho sé" };
const TYPES: Record<ReportedType, string> = { relapse: "Brot (recaiguda)", pseudo: "Pseudobrot", fatigue: "Fluctuació de fatiga", other: "Un altre" };
/** Fora de l'EM no hi ha brots ni pseudobrots: un empitjorament s'anota com a «other». */
const typesFor = (disease: DiseaseId) => (disease === "ms" ? TYPES : { fatigue: "Fluctuació de cansament", other: "Empitjorament o canvi important" }) as Partial<Record<ReportedType, string>>;
const markerFor = (disease: DiseaseId): ReportedType => (disease === "ms" ? "relapse" : "other");
const SOURCES: Record<TypeSource, string> = {
  suspected: "Ho sospito jo",
  self_reported: "És la meva descripció",
  clinician_reported: "M’ho ha dit un professional sanitari",
};

/** Only the input fields go back to the server (never id or server timestamps). Provenance is always
 * sent, with explicit nulls, so that choosing «Sense tipus» really clears a stored type. */
function payload(value: EpisodeInput): EpisodeInput {
  const { start_at, end_at, symptoms, intensity, impact, infection, classification, notes } = value;
  const signs = value.crisis_signs ?? [];
  const paired = Boolean(value.reported_type && value.type_source);
  return {
    start_at, end_at, symptoms, intensity, impact, infection, classification, notes,
    symptom_change: value.symptom_change ?? null,
    reported_type: paired ? value.reported_type : null,
    type_source: paired ? value.type_source : null,
    crisis_signs: signs.length ? signs : null,
  };
}

const crisisDraft = (disease: DiseaseId): EpisodeInput => ({ ...blank(), intensity: 2, reported_type: markerFor(disease), type_source: "suspected", crisis_signs: [] });

function NotifyTeam({ episode, disease, signLabel, onDone }: { episode: Episode; disease: DiseaseId; signLabel: (id: string) => string; onDone: () => void }) {
  const words = eventWords(disease);
  const { data } = useLoad(() => api<RelationDetail[]>("/care/relations"));
  const [sent, setSent] = useState<string[]>([]);
  const [failure, setFailure] = useState("");
  const team = (data ?? []).filter((item) => item.status === "active");
  const signs = (episode.crisis_signs ?? []).map(signLabel);
  const text = [
    `He marcat un possible ${words.name} a l’app (inici: ${formatDateTime(episode.start_at)}).`,
    signs.length ? `Signes nous: ${signs.join(", ").toLowerCase()}.` : "",
    episode.notes ? `Què em passa: ${episode.notes}` : "",
  ].filter(Boolean).join(" ");

  async function notify(relation: RelationDetail) {
    setFailure("");
    try {
      await write(`/care/relations/${encodeURIComponent(relation.id)}/messages`, { body: text }, "POST");
      setSent((current) => [...current, relation.id]);
    } catch (problem) {
      setFailure(errorMessage(problem));
    }
  }

  return (
    <section className="card stack brot-notify" data-testid="brot-notify" aria-labelledby="brot-notify-title">
      <h3 id="brot-notify-title" className="row" style={{ gap: ".4rem", margin: 0 }}><CheckCircle2 size={20} aria-hidden="true" />{disease === "ms" ? "Brot desat" : "Episodi desat"}</h3>
      <p style={{ margin: 0 }}>S’ha generat l’informe {disease === "ms" ? "del brot" : "de l’episodi"}: el tens a Menú → «Informes». Els professionals amb qui comparteixes els informes el veuran com a pendent de llegir.</p>
      {data && team.length === 0 && <p className="note" style={{ margin: 0 }}>Encara no tens cap professional associat. Ho pots fer a Menú → Contacte professional.</p>}
      {team.length > 0 && (
        <>
          <p style={{ margin: 0, fontWeight: 700 }}>Vols avisar ara el teu equip pel xat?</p>
          <blockquote className="brot-message">{text}</blockquote>
          <div className="row">
            {team.map((relation) => sent.includes(relation.id)
              ? <span key={relation.id} className="note" data-testid={`brot-notified-${relation.counterpart.username}`}>Avisat: {relation.counterpart.username}</span>
              : <Button key={relation.id} variant="secondary" data-testid={`brot-notify-${relation.counterpart.username}`} onClick={() => void notify(relation)}>
                  <BellRing size={18} aria-hidden="true" />Avisa {relation.counterpart.username}
                </Button>)}
          </div>
        </>
      )}
      {failure && <ErrorState message={failure} />}
      <Button variant="ghost" onClick={onDone}>D’acord</Button>
    </section>
  );
}

export default function Episodes({ catalog, onClose, crisis = false, disease = "ms" }: {
  catalog: CatalogItem[]; onClose: () => void; crisis?: boolean; disease?: DiseaseId;
}) {
  const { data, error, loading, reload } = useLoad(() => api<Episode[]>("/episodes"));
  const [editing, setEditing] = useState<{ id: string | null; value: EpisodeInput; direct?: boolean } | null>(crisis ? { id: null, value: crisisDraft(disease), direct: true } : null);
  const diseases = useDiseaseList();
  // null: els signes d'aquesta malaltia encara no han arribat (carregant o error amb reintent).
  const known = knownSigns(disease, diseases);
  const signs = known ?? [];
  const signLabel = (id: string) => signs.find((sign) => sign.id === id)?.label ?? id;
  const words = eventWords(disease);
  const marker = markerFor(disease);
  const types = typesFor(disease);
  const typeLabel = (type: ReportedType) => types[type] ?? TYPES[type];
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  // Després de desar un brot: proposa avisar l'equip sanitari pel xat (mai automàticament).
  const [relapse, setRelapse] = useState<Episode | null>(null);
  const dialog = useDialog<HTMLDivElement>(onClose);
  // Enrere des del formulari torna a la llista, tret que s'hagi obert directament per marcar un brot.
  useBack(() => setEditing(null), Boolean(editing && !editing.direct));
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
      const saved = await write<Episode>(editing.id ? `/episodes/${editing.id}` : "/episodes", payload(editing.value), editing.id ? "PUT" : "POST");
      if (saved.reported_type === marker || (saved.crisis_signs ?? []).length > 0) setRelapse(saved);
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
          <h2 id="episodes-title" tabIndex={-1}>{crisis && editing && !editing.id ? (disease === "ms" ? "Marcar un possible brot" : words.button) : "Episodis d’empitjorament"}</h2>
          <Button variant="ghost" className="btn-icon" onClick={onClose} aria-label="Tanca"><X size={22} aria-hidden="true" /></Button>
        </header>
        <p className="note safety">Si l’episodi és important o persisteix, contacta amb el teu equip sanitari. En una emergència a Espanya, truca al 112.</p>
        {relapse && !value && <NotifyTeam episode={relapse} disease={disease} signLabel={signLabel} onDone={() => setRelapse(null)} />}
        {value ? (
          <form className="stack" onSubmit={save}>
            <fieldset className="choice crisis-box" data-testid="episode-crisis">
              <legend>{words.question}</legend>
              <p className="muted" style={{ margin: 0 }}>{disease === "ms"
                ? "Marca-ho si tens signes nous o molt més forts que duren més de 24 hores. No canvia la xifra de la previsió. Genera un informe del brot (PDF) que trobaràs a Menú → Informes i que veu el teu equip si li comparteixes els informes."
                : `${words.hint} No canvia l’índex de tendència. Genera un informe de l’episodi (PDF) que trobaràs a Menú → Informes i que veu el teu equip si li comparteixes els informes.`}</p>
              <div className="chips">
                <button type="button" className={`chip ${value.reported_type === marker ? "chip-on" : ""}`} aria-pressed={value.reported_type === marker}
                  data-testid="episode-crisis-yes"
                  onClick={() => set({ reported_type: marker, type_source: value.type_source ?? "suspected" })}>{disease === "ms" ? "Sí, crec que és un brot" : "Sí"}</button>
                <button type="button" className={`chip ${value.reported_type !== marker ? "chip-on" : ""}`} aria-pressed={value.reported_type !== marker}
                  onClick={() => set(value.reported_type === marker ? { reported_type: null, type_source: null } : {})}>No</button>
              </div>
              {known === null && (
                <div className="stack" style={{ gap: ".4rem", marginTop: ".5rem" }} data-testid="episode-signs-state">
                  {diseases.failed ? (
                    <>
                      <p role="alert" style={{ margin: 0 }}>No s’han pogut carregar els signes de la teva malaltia. El que ja has escrit es conserva.</p>
                      <Button variant="secondary" data-testid="episode-signs-retry" onClick={diseases.retry}>Torna-ho a provar</Button>
                    </>
                  ) : <p role="status" className="muted" style={{ margin: 0 }}>Carregant els signes de la teva malaltia…</p>}
                </div>
              )}
              {signs.length > 0 && <>
              <p style={{ margin: ".5rem 0 0", fontWeight: 700 }}>{disease === "ms" ? "Quins signes nous tens?" : "Què ha canviat?"}</p>
              <div className="chips" role="group" aria-label={disease === "ms" ? "Signes nous" : "Signes del canvi"}>
                {signs.map(({ id, label: text }) => {
                  const on = (value.crisis_signs ?? []).includes(id);
                  return <button key={id} type="button" className={`chip ${on ? "chip-on" : ""}`} aria-pressed={on} data-testid={`sign-${id}`}
                    onClick={() => set({ crisis_signs: on ? (value.crisis_signs ?? []).filter((sign) => sign !== id) : [...(value.crisis_signs ?? []), id] })}>{text}</button>;
                })}
              </div>
              </>}
              <label className="field" style={{ marginTop: ".5rem" }}>Explica què et passa (opcional)
                <textarea aria-label="Explica què et passa" data-testid="episode-crisis-notes" rows={3} maxLength={500} value={value.notes}
                  placeholder={disease === "ms" ? "P. ex. des d’ahir al matí veig borrós de l’ull dret i noto formigueig a la mà." : "P. ex. des d’ahir em costa més caminar i estic més cansat que de costum."}
                  onChange={(event) => set({ notes: event.target.value })} />
              </label>
              <p className="note safety" style={{ margin: 0 }}>{disease === "ms"
                ? "Si de cop perds la visió, la força o la parla, truca al 112."
                : "Si de cop tens dificultat greu per respirar, empassar o parlar, o una confusió sobtada, truca al 112."}</p>
            </fieldset>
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
                  {Object.entries(types).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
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
                      <p className="muted" data-testid={`episode-type-${episode.id}`}>Tipus anotat: {typeLabel(episode.reported_type)} · {SOURCES[episode.type_source].toLowerCase()}</p>
                    )}
                    {(episode.crisis_signs ?? []).length > 0 && (
                      <p data-testid={`episode-signs-${episode.id}`}><strong>Signes:</strong> {(episode.crisis_signs ?? []).map(signLabel).join(", ")}</p>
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

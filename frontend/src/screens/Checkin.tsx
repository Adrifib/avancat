import { useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { api, errorMessage, write } from "../api";
import { formatDate } from "../format";
import type { CatalogItem, Daily, Session, Values } from "../types";
import { Button, Dialog, ErrorState } from "../ui";

const CORE = ["fatigue", "sleep_quality", "activity", "stress"];

export default function Checkin({ session, catalog, date, existing, onSaved, onDeleted, onClose }: {
  session: Session;
  catalog: CatalogItem[];
  date: string;
  existing: Daily | null;
  onSaved: (entry: Daily) => void;
  onDeleted: () => void;
  onClose: () => void;
}) {
  const fields = useMemo(() => {
    const ids = [...new Set([...CORE, ...(session.profile.favorites ?? []), "mood"])].slice(0, 6);
    return ids.map((id) => catalog.find((item) => item.id === id)).filter((item): item is CatalogItem => Boolean(item));
  }, [catalog, session.profile.favorites]);
  const [values, setValues] = useState<Values>(() => ({ ...(existing?.values ?? {}) }));
  const [usual, setUsual] = useState<boolean | null>(() => {
    if (existing?.usual) return true;
    const readings = catalog.filter(item => item.category !== "context" && existing?.values[item.id] != null);
    return existing?.complete && readings.length < 4 ? false : null;
  });
  const [worsening, setWorsening] = useState<boolean | null>(existing?.worsening ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const sending = useRef(false);
  const optional = catalog.filter(item => !fields.includes(item));
  const infection = optional.find(item => item.id === "infection");

  async function run(action: () => Promise<void>) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (confirmDelete) return;
    void run(async () => onSaved(await write<Daily>(`/daily/${date}`, { values, usual, worsening })));
  }

  const renderField = (item: CatalogItem) => (
    <div className="field" key={item.id}>
      <label htmlFor={`checkin-${item.id}`}>{item.label}</label>
      <select id={`checkin-${item.id}`} value={values[item.id] ?? ""}
        onChange={event => {
          const value = event.target.value;
          setValues(current => ({ ...current, [item.id]: value === "" ? null : Number(value) }));
        }}>
        <option value="">Sense resposta</option>
        {(item.kind === "ternary" ? item.options.slice(0, 2) : item.options).map((option, index) =>
          <option key={index} value={index}>{index} · {option}</option>,
        )}
      </select>
    </div>
  );

  return (
    <Dialog labelledBy="checkin-title" onClose={() => { if (!sending.current) onClose(); }}>
      <form className="sheet-body stack" onSubmit={submit}>
        <header className="sheet-head">
          <h2 id="checkin-title">Registre del {formatDate(date)}</h2>
          <Button variant="ghost" onClick={onClose} disabled={busy} aria-label="Tanca">✕</Button>
        </header>
        <fieldset className="choice stack" disabled={busy || confirmDelete}>
          <label className="toggle">
            <input type="checkbox" checked={usual === true} onChange={event => setUsual(event.target.checked ? true : null)} />
            <span>Em trobava com en un dia habitual</span>
          </label>
          {fields.map(renderField)}
          <fieldset className="choice">
            <legend>Vas notar un empitjorament respecte al que és habitual?</legend>
            <div className="chips">
              {([[true, "Sí"], [false, "No"], [null, "Sense resposta"]] as const).map(([value, label]) => (
                <button key={label} type="button" className={`chip ${worsening === value ? "chip-on" : ""}`} aria-pressed={worsening === value}
                  onClick={() => setWorsening(value)}>{label}</button>
              ))}
            </div>
          </fieldset>
          <details className="details-toggle">
            <summary>Més símptomes i context</summary>
            <div className="stack">
              {infection && renderField(infection)}
              {optional.filter(item => item !== infection).map(renderField)}
            </div>
          </details>
        </fieldset>
        {error && <ErrorState message={error} />}
        <Button type="submit" disabled={busy || confirmDelete} data-testid="checkin-save">{busy ? "Processant…" : "Desa el registre"}</Button>
        {existing && (confirmDelete ? (
          <section aria-label="Confirma la supressió">
            <p>Vols suprimir aquest registre del diari?</p>
            <div className="row">
              <Button variant="secondary" disabled={busy} onClick={() => setConfirmDelete(false)}>Cancel·la</Button>
              <Button variant="danger" disabled={busy} onClick={() => run(async () => {
                await api(`/daily/${date}`, { method: "DELETE" });
                onDeleted();
              })}>Suprimeix el registre</Button>
            </div>
          </section>
        ) : <Button variant="ghost" disabled={busy} onClick={() => setConfirmDelete(true)}>Suprimeix aquest registre</Button>)}
      </form>
    </Dialog>
  );
}

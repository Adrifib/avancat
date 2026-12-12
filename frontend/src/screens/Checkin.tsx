import { useMemo, useState } from "react";
import type { FormEvent } from "react";
import { errorMessage, write } from "../api";
import { formatDate } from "../format";
import type { CatalogItem, Daily, Session, Values } from "../types";
import { Button, ErrorState } from "../ui";
import { useDialog } from "../ui/useDialog";

const CORE = ["fatigue", "sleep_quality", "activity", "stress"];
const EXTRA = ["mood", "infection"];

export default function Checkin({ session, catalog, date, existing, onSaved, onClose }: {
  session: Session;
  catalog: CatalogItem[];
  date: string;
  existing: Daily | null;
  onSaved: (entry: Daily) => void;
  onClose: () => void;
}) {
  const fields = useMemo(() => {
    const ids = [...CORE, ...(session.profile.favorites ?? []).filter((id) => !CORE.includes(id))].slice(0, 6);
    return ids.map((id) => catalog.find((item) => item.id === id)).filter((item): item is CatalogItem => Boolean(item));
  }, [catalog, session.profile.favorites]);
  const extra = useMemo(() => catalog.filter((item) => EXTRA.includes(item.id) && !fields.includes(item)), [catalog, fields]);
  const [values, setValues] = useState<Values>(() => ({ ...(existing?.values ?? {}) }));
  const [usual, setUsual] = useState(existing?.usual ?? false);
  const [worsening, setWorsening] = useState<boolean | null>(existing?.worsening ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialog = useDialog<HTMLDivElement>(onClose);

  const renderField = (item: CatalogItem) => (
          <div className="field" key={item.id}>
            <label htmlFor={`checkin-${item.id}`}>{item.label}</label>
            <select id={`checkin-${item.id}`} value={values[item.id] ?? ""}
              onChange={(event) => setValues({ ...values, [item.id]: event.target.value === "" ? null : Number(event.target.value) })}>
              <option value="">Sense resposta</option>
              {item.kind === "ternary"
                ? [<option key="1" value={1}>Sí</option>, <option key="0" value={0}>No</option>]
                : item.options.map((option, index) => <option key={index} value={index}>{index} · {option}</option>)}
            </select>
          </div>
  );

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const payload: Values = {};
    for (const [key, value] of Object.entries(values)) payload[key] = value ?? null;
    try {
      onSaved(await write<Daily>(`/daily/${date}`, { values: payload, usual, worsening }));
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="checkin-title" ref={dialog}>
      <form className="sheet-body stack" onSubmit={submit}>
        <header className="sheet-head">
          <h2 id="checkin-title" tabIndex={-1}>Registre del {formatDate(date)}</h2>
          <Button variant="ghost" onClick={onClose} aria-label="Tanca">✕</Button>
        </header>
        <label className="toggle">
          <input type="checkbox" checked={usual} onChange={(event) => setUsual(event.target.checked)} />
          <span>Avui estic com sempre</span>
        </label>
        {fields.map(renderField)}
        <details className="more">
          <summary>Més camps (opcionals)</summary>
          <div className="stack">{extra.map(renderField)}</div>
        </details>
        <fieldset className="choice">
          <legend>Has notat un empitjorament respecte a l’habitual?</legend>
          <div className="chips">
            {([[true, "Sí"], [false, "No"], [null, "No ho sé"]] as const).map(([value, label]) => (
              <button key={label} type="button" className={`chip ${worsening === value ? "chip-on" : ""}`} aria-pressed={worsening === value}
                onClick={() => setWorsening(value)}>{label}</button>
            ))}
          </div>
        </fieldset>
        <p className="note">Deixar una pregunta sense resposta no és el mateix que respondre 0.</p>
        {error && <ErrorState message={error} />}
        <Button type="submit" disabled={busy} data-testid="checkin-save">{busy ? "Desant…" : "Desa el registre"}</Button>
      </form>
    </div>
  );
}

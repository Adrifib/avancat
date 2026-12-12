import { Check, CheckCircle2, MessageSquareText, Save } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { errorMessage, write } from "../api";
import Assistant from "../features/assistant/Assistant";
import { EMOJI, SHORT, groupsFor, optionsFor, valueLabel } from "../symptoms";
import type { CatalogItem, Daily, Session, Values } from "../types";
import { Button, ErrorState } from "../ui";

const CORE = ["fatigue", "sleep_quality", "activity", "stress"];

function Tile({ item, value, active, onPick }: { item: CatalogItem; value: number | null | undefined; active: boolean; onPick: () => void }) {
  const answered = value != null;
  const answer = valueLabel(item, value);
  return (
    <button type="button" className={`tile${answered ? " tile-on" : ""}${active ? " tile-active" : ""}`} data-testid={`tile-${item.id}`}
      aria-expanded={active} aria-controls={`levels-${item.id}`} onClick={onPick}
      aria-label={`${item.label}${answer ? `: ${answer}` : ", sense resposta"}`}>
      {answered && <span className="tile-check" aria-hidden="true"><Check size={14} strokeWidth={3} /></span>}
      <span className="tile-emoji" aria-hidden="true">{EMOJI[item.id] ?? "•"}</span>
      <span aria-hidden="true">{SHORT[item.id] ?? item.label}</span>
      {answer && <span className="tile-value" aria-hidden="true">{answer}</span>}
    </button>
  );
}

/**
 * Daily log organised by category. Used inline on Avui and inside the edit sheet from Diari.
 * A tile is "selected" once it has an answer; an unanswered tile is saved as "no answer", never as 0.
 */
export default function CheckinForm({ session, catalog, date, existing, onSaved, submitLabel = "Desar el registre", textAssistant = true }: {
  session: Session;
  catalog: CatalogItem[];
  date: string;
  existing: Daily | null;
  onSaved: (entry: Daily) => void;
  submitLabel?: string;
  /** Off inside the voice sheet, which already is an assistant. */
  textAssistant?: boolean;
}) {
  const core = useMemo(() => {
    const ids = [...CORE, ...(session.profile.favorites ?? []).filter((id) => !CORE.includes(id))].slice(0, 6);
    return new Set(ids.filter((id) => catalog.some((item) => item.id === id)));
  }, [catalog, session.profile.favorites]);
  const byId = useMemo(() => new Map(catalog.map((item) => [item.id, item])), [catalog]);
  const [values, setValues] = useState<Values>(() => ({ ...(existing?.values ?? {}) }));
  const [usual, setUsual] = useState(existing?.usual ?? false);
  const [worsening, setWorsening] = useState<boolean | null>(existing?.worsening ?? null);
  const [active, setActive] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [assistant, setAssistant] = useState(false);
  const [assisted, setAssisted] = useState<number | null>(null);
  const assistantButton = useRef<HTMLButtonElement>(null);

  function closeAssistant() {
    setAssistant(false);
    requestAnimationFrame(() => assistantButton.current?.focus());
  }

  function applyAssistant(patch: Record<string, number>) {
    setValues((current) => ({ ...current, ...patch }));
    setSaved(false);
    setAssisted(Object.keys(patch).length);
    closeAssistant();
  }

  const groups = useMemo(() => groupsFor(catalog), [catalog]);
  const sections = (inCore: boolean) => groups
    .map((group) => ({ ...group, list: group.items.filter((id) => core.has(id) === inCore).map((id) => byId.get(id)).filter((item): item is CatalogItem => Boolean(item)) }))
    .filter((group) => group.list.length > 0);
  const answered = Object.values(values).filter((value) => value != null).length;

  function pick(id: string, value: number | null) {
    setValues({ ...values, [id]: value });
    setSaved(false);
    setActive(null);
  }

  function renderGroup(group: ReturnType<typeof sections>[number]) {
    const open = group.list.find((item) => item.id === active);
    return (
      <fieldset key={group.id} className={`category ${group.className}`}>
        <legend className="category-title">{group.label}</legend>
        <div className="tiles">
          {group.list.map((item) => (
            <Tile key={item.id} item={item} value={values[item.id]} active={active === item.id}
              onPick={() => setActive(active === item.id ? null : item.id)} />
          ))}
        </div>
        {open && (
          <div className="levels" id={`levels-${open.id}`}>
            <p className="levels-title" id={`levels-${open.id}-title`}>{open.label}</p>
            <div className="chips" role="radiogroup" aria-labelledby={`levels-${open.id}-title`}>
              {optionsFor(open).map((option) => {
                const on = values[open.id] === option.value;
                return (
                  <button key={option.value} type="button" role="radio" aria-checked={on} className={`chip${on ? " chip-on" : ""}`}
                    onClick={() => pick(open.id, option.value)}>
                    {on && <Check size={16} aria-hidden="true" />}{option.label}
                  </button>
                );
              })}
              <button type="button" className="chip chip-clear" onClick={() => pick(open.id, null)}>Sense resposta</button>
            </div>
          </div>
        )}
      </fieldset>
    );
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const payload: Values = {};
    for (const [key, value] of Object.entries(values)) payload[key] = value ?? null;
    try {
      const entry = await write<Daily>(`/daily/${date}`, { values: payload, usual, worsening });
      setSaved(true);
      onSaved(entry);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  const extra = sections(false);
  return (
    <form className="checkin" onSubmit={submit} data-testid="checkin-form">
      {!textAssistant ? null : assistant ? (
        <Assistant catalog={catalog} values={values} date={date} today={session.today} onApply={applyAssistant} onClose={closeAssistant} />
      ) : (
        <button type="button" ref={assistantButton} className="btn btn-secondary btn-block" data-testid="assistant-open"
          style={{ marginBottom: ".75rem" }} onClick={() => { setAssisted(null); setAssistant(true); }}>
          <MessageSquareText size={20} aria-hidden="true" />Explica-ho amb paraules o amb la veu
        </button>
      )}
      {assisted != null && (
        <p className="note" role="status" data-testid="assistant-applied">
          {assisted === 1 ? "S’ha aplicat 1 camp" : `S’han aplicat ${assisted} camps`} de l’assistent. Revisa’ls i prem «{submitLabel}» per desar-los.
        </p>
      )}
      <div data-testid="checkin-core">{sections(true).map(renderGroup)}</div>
      {extra.length > 0 && (
        <details className="more" style={{ marginTop: ".75rem" }}>
          <summary>Més símptomes (opcionals)</summary>
          <div>{extra.map(renderGroup)}</div>
        </details>
      )}
      <label className="toggle" style={{ marginTop: ".5rem" }}>
        <input type="checkbox" checked={usual} onChange={(event) => { setUsual(event.target.checked); setSaved(false); }} />
        <span>Avui estic com sempre</span>
      </label>
      <fieldset className="choice">
        <legend>Has notat un empitjorament respecte a l’habitual?</legend>
        <div className="chips">
          {([[true, "Sí"], [false, "No"], [null, "No ho sé"]] as const).map(([value, label]) => (
            <button key={label} type="button" className={`chip ${worsening === value ? "chip-on" : ""}`} aria-pressed={worsening === value}
              onClick={() => { setWorsening(value); setSaved(false); }}>{worsening === value && <Check size={16} aria-hidden="true" />}{label}</button>
          ))}
        </div>
      </fieldset>
      <p className="note" style={{ marginTop: ".75rem" }}>Toca un símptoma per indicar com el notes. Deixar-lo sense resposta no és el mateix que respondre «Cap».</p>
      {error && <ErrorState message={error} />}
      <div className="log-actions">
        {saved && <p className="saved-msg" role="status"><CheckCircle2 size={20} aria-hidden="true" /> Registre desat. Gràcies!</p>}
        <Button type="submit" disabled={busy} data-testid="checkin-save" className="btn-block">
          <Save size={20} aria-hidden="true" />{busy ? "Desant…" : submitLabel}
        </Button>
        <p className="note" style={{ margin: 0, textAlign: "center" }} aria-live="polite">{answered} {answered === 1 ? "resposta" : "respostes"}</p>
      </div>
    </form>
  );
}

import { useState } from "react";
import { api, errorMessage, write } from "../api";
import { EMPTY, formatDateTime, formatShortDate, recentDates } from "../format";
import type { CatalogItem, Daily, Forecast, Journal, Outcome, Window } from "../types";
import { Button, Card, Empty, ErrorState, Field, Loading } from "../ui";
import { useLoad } from "../ui/useLoad";

function Trend({ entries, today }: { entries: Daily[]; today: string }) {
  const byDate = new Map(entries.map(day => [day.date, day]));
  return (
    <figure className="trend">
      <ol className="bars" aria-label="Fatiga per dia">
        {recentDates(today, 7).map(date => {
          const entry = byDate.get(date);
          const value = entry?.values.fatigue;
          return (
            <li key={date} className="bar-slot">
              <span className="sr-only">{formatShortDate(date)}. {value == null ? entry ? "Sense resposta de fatiga." : "Sense registre." : `Fatiga ${value} de 3.`}</span>
              <strong aria-hidden>{value ?? (entry ? "·" : "—")}</strong>
              <span className="bar-track" aria-hidden>
                {value != null && <span className="bar" style={{ height: `${7 + value * 31}%` }} />}
              </span>
              <span aria-hidden>{Number(date.slice(8))}</span>
            </li>
          );
        })}
      </ol>
      <figcaption className="legend">
        Fatiga de 0 (cap) a 3 (intensa). — Sense registre. · Fatiga sense resposta.
      </figcaption>
    </figure>
  );
}

function OutcomeRow({ window, current, timezone, onSaved }: {
  window: Window; current?: boolean | null; timezone: string; onSaved: (outcome: Outcome) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function answer(worsening: boolean | null) {
    setBusy(true);
    setError(null);
    try {
      onSaved(await write<Outcome>(`/outcomes/${window.id}`, { worsening }));
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className="outcome" data-testid={`outcome-${window.id}`}>
      <p><strong>{formatDateTime(window.start_at, timezone)} – {formatDateTime(window.end_at, timezone)}</strong></p>
      {window.episode_suggested && <p className="note">Hi ha un episodi registrat en aquesta finestra.</p>}
      <p>Vas tenir un empitjorament respecte al teu habitual?</p>
      <div className="row">
        <Button variant={current === true ? "primary" : "secondary"} disabled={busy} data-testid="outcome-yes" aria-pressed={current === true} onClick={() => answer(true)}>Sí</Button>
        <Button variant={current === false ? "primary" : "secondary"} disabled={busy} data-testid="outcome-no" aria-pressed={current === false} onClick={() => answer(false)}>No</Button>
        {current != null && <Button variant="ghost" disabled={busy} onClick={() => answer(null)}>Retira la resposta</Button>}
      </div>
      {error && <ErrorState message={error} />}
    </li>
  );
}

export default function Diary({ catalog, onEdit, onSettings, today, timezone, version }: {
  catalog: CatalogItem[]; onEdit: (date: string, entry?: Daily | null) => void; onSettings: () => void;
  today: string; timezone: string; version: number;
}) {
  const [selected, setSelected] = useState(today);
  const [message, setMessage] = useState("");
  const journal = useLoad(signal => api<Journal>("/daily", { signal }), [version, today]);
  const forecast = useLoad(signal => api<Forecast>("/predictions", { signal }), [version]);
  const label = (id: string) => catalog.find((item) => item.id === id)?.label ?? id;
  const closed = forecast.data?.pending ?? [];
  const outcomes = forecast.data?.outcomes ?? [];

  function outcomeSaved(outcome: Outcome) {
    setMessage(outcome.worsening == null ? "Resposta retirada." : "Resposta desada.");
    void forecast.reload();
  }

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Diari</h1>
        {journal.data && <p className="muted">Ratxa: {journal.data.streak.current} dies · millor {journal.data.streak.best}</p>}
      </header>
      <form className="card row diary-picker" onSubmit={event => {
        event.preventDefault();
        const entry = journal.data ? journal.data.entries.find(day => day.date === selected) ?? null : undefined;
        onEdit(selected, entry);
      }}>
        <Field label="Data del registre" htmlFor="diary-date">
          <input id="diary-date" type="date" value={selected} required max={today} onChange={event => setSelected(event.target.value)} />
        </Field>
        <Button type="submit">Obre el registre</Button>
      </form>

      {message && <p className="notice" role="status">{message}</p>}
      {forecast.error && <ErrorState message={forecast.error} onRetry={forecast.reload} />}
      {forecast.loading && !forecast.data && <Loading label="Carregant les finestres…" />}
      {closed.length > 0 && (
        <Card title="Confirma les finestres tancades">
          <ul className="outcomes">
            {closed.map((window) => <OutcomeRow key={window.id} window={window} timezone={timezone} onSaved={outcomeSaved} />)}
          </ul>
        </Card>
      )}
      {outcomes.length > 0 && (
        <Card>
          <details className="details-toggle">
            <summary>Confirmacions anteriors ({outcomes.length})</summary>
            <ul className="outcomes">
              {outcomes.map(outcome => (
                <OutcomeRow key={outcome.id} window={outcome} current={outcome.worsening} timezone={timezone} onSaved={outcomeSaved} />
              ))}
            </ul>
          </details>
        </Card>
      )}

      {journal.loading && !journal.data && <Loading />}
      {journal.error && <ErrorState message={journal.error} onRetry={journal.reload} />}
      {journal.data && (
        <>
          <Card title="Fatiga dels darrers set dies"><Trend entries={journal.data.entries} today={today} /></Card>
          <Card title="Registres">
            {journal.data.entries.length === 0 ? <Empty>Encara no hi ha registres.</Empty> : (
              <ul className="entries">
                {journal.data.entries.map((entry) => (
                  <li key={entry.date} className="entry" data-testid={`diary-entry-${entry.date}`}>
                    <div className="entry-head">
                      <strong>{formatShortDate(entry.date)}</strong>
                      <Button variant="ghost" onClick={() => onEdit(entry.date, entry)} aria-label={`Edita el registre del ${formatShortDate(entry.date)}`}>Edita</Button>
                    </div>
                    <p className="muted">
                      {entry.worsening === true ? "Empitjorament declarat" : entry.worsening === false ? "Sense empitjorament declarat" : "Sense confirmació d’empitjorament"}
                      {entry.usual && " · Dia habitual"}
                      {!entry.complete && " · incomplet"}
                    </p>
                    <ul className="values">
                      {Object.entries(entry.values).map(([id, value]) => (
                        <li key={id}><span>{label(id)}</span> <strong>{value ?? EMPTY}</strong></li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
      <Button variant="secondary" onClick={onSettings}>Personalitza el diari</Button>
    </div>
  );
}

import { useState } from "react";
import { api, errorMessage, write } from "../api";
import { EMPTY, formatDateTime, formatShortDate } from "../format";
import type { CatalogItem, Daily, Forecast, Journal, Outcome, Window } from "../types";
import { Button, Card, Empty, ErrorState, Loading } from "../ui";
import { useLoad } from "../ui/useLoad";

function Trend({ entries }: { entries: Daily[] }) {
  const days = [...entries].slice(0, 14).reverse();
  if (days.length < 2) return <Empty>Calen almenys dos registres per veure la tendència.</Empty>;
  const known = days.filter((day) => day.values.fatigue != null);
  const average = known.length ? known.reduce((sum, day) => sum + (day.values.fatigue ?? 0), 0) / known.length : null;
  const recent = known.slice(-3);
  const recentAverage = recent.length ? recent.reduce((sum, day) => sum + (day.values.fatigue ?? 0), 0) / recent.length : null;
  let summary = "Sense prou dades de fatiga per descriure la tendència.";
  if (average != null && recentAverage != null) {
    const diff = recentAverage - average;
    summary = Math.abs(diff) < 0.3
      ? "La fatiga dels últims 3 registres és similar a la de les dues últimes setmanes."
      : diff > 0
        ? "La fatiga dels últims 3 registres és més alta que la mitjana de les dues últimes setmanes."
        : "La fatiga dels últims 3 registres és més baixa que la mitjana de les dues últimes setmanes.";
  }
  return (
    <figure className="trend">
      <div className="bars" role="img" aria-label={`Fatiga dels últims ${days.length} dies. ${summary}`}>
        {days.map((day) => (
          <div key={day.date} className="bar-slot" title={`${formatShortDate(day.date)}: ${day.values.fatigue ?? "sense resposta"}`}>
            {day.values.fatigue == null
              ? <span className="bar bar-missing" />
              : <span className={`bar ${day.worsening ? "bar-worse" : ""}`} style={{ height: `${12 + day.values.fatigue * 28}%` }} />}
          </div>
        ))}
      </div>
      <figcaption>
        <p>{summary}</p>
        <p className="legend"><span className="key key-bar" /> Fatiga (0–3) <span className="key key-worse" /> Dia amb empitjorament <span className="key key-missing" /> Sense resposta</p>
      </figcaption>
    </figure>
  );
}

function OutcomeRow({ window, current, onSaved }: { window: Window; current?: boolean | null; onSaved: (outcome: Outcome) => void }) {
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
      <p><strong>{formatDateTime(window.start_at)} – {formatDateTime(window.end_at)}</strong></p>
      {window.episode_suggested && <p className="note">Hi ha un episodi registrat en aquesta finestra.</p>}
      <p>Vas tenir un empitjorament respecte al teu habitual?</p>
      <div className="row">
        <Button variant={current === true ? "primary" : "secondary"} disabled={busy} data-testid="outcome-yes" aria-pressed={current === true} onClick={() => answer(true)}>Sí</Button>
        <Button variant={current === false ? "primary" : "secondary"} disabled={busy} data-testid="outcome-no" aria-pressed={current === false} onClick={() => answer(false)}>No</Button>
        {current != null && <Button variant="ghost" disabled={busy} onClick={() => answer(null)}>Esborra</Button>}
      </div>
      {error && <ErrorState message={error} />}
    </li>
  );
}

export default function Diary({ catalog, onEdit, version }: { catalog: CatalogItem[]; onEdit: (date: string, entry: Daily | null) => void; version: number }) {
  const journal = useLoad(() => api<Journal>("/daily"), [version]);
  const forecast = useLoad(() => api<Forecast>("/predictions"), [version]);
  const label = (id: string) => catalog.find((item) => item.id === id)?.label ?? id;
  const closed = forecast.data?.pending.filter((window) => Date.parse(window.end_at) <= Date.now()) ?? [];

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Diari</h1>
        {journal.data && <p className="muted">Ratxa: {journal.data.streak.current} dies · millor {journal.data.streak.best}</p>}
      </header>

      {forecast.error && <ErrorState message={forecast.error} onRetry={forecast.reload} />}
      {closed.length > 0 && (
        <Card title="Confirma les finestres tancades">
          <ul className="outcomes">
            {closed.map((window) => <OutcomeRow key={window.id} window={window} onSaved={() => void forecast.reload()} />)}
          </ul>
        </Card>
      )}
      {forecast.data && forecast.data.outcomes.length > 0 && (
        <Card title="Confirmacions anteriors">
          <ul className="outcomes">
            {[...forecast.data.outcomes].reverse().slice(0, 5).map((outcome) => (
              <OutcomeRow key={outcome.id} window={outcome} current={outcome.worsening} onSaved={() => void forecast.reload()} />
            ))}
          </ul>
        </Card>
      )}

      {journal.loading && !journal.data && <Loading />}
      {journal.error && <ErrorState message={journal.error} onRetry={journal.reload} />}
      {journal.data && (
        <>
          <Card title="Tendència de fatiga"><Trend entries={journal.data.entries} /></Card>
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
                      {entry.usual ? "Com sempre" : entry.worsening ? "Empitjorament indicat" : entry.worsening === false ? "Sense empitjorament" : "Empitjorament: no ho sé"}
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
    </div>
  );
}

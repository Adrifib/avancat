import { CalendarDays, CheckCircle2, Flame, Pencil, TrendingUp } from "lucide-react";
import { useState } from "react";
import { EMOJI, valueLabel } from "../symptoms";
import { api, errorMessage, write } from "../api";
import { EMPTY, formatDateTime, formatShortDate, plural } from "../format";
import type { CatalogItem, Daily, Forecast, Journal, Outcome, Window } from "../types";
import { Button, Card, Empty, ErrorState, Loading } from "../ui";
import { useLoad } from "../ui/useLoad";
import ReportsList from "../features/reports/ReportsList";

const WELLBEING = new Set(["fatigue", "sleep_quality", "activity", "stress", "mood"]);

function lastDays(today: string, count: number) {
  const [year, month, day] = today.split("-").map(Number);
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(year, month - 1, day - (count - 1 - index)));
    return date.toISOString().slice(0, 10);
  });
}

function Trend({ entries, today }: { entries: Daily[]; today: string }) {
  const byDate = new Map(entries.map((entry) => [entry.date, entry]));
  const days = lastDays(today, 14).map((date) => ({ date, entry: byDate.get(date) ?? null }));
  const known = days.flatMap(({ entry }) => entry?.values.fatigue != null ? [entry.values.fatigue] : []);
  if (known.length < 2) return <Empty>Calen almenys dos registres amb fatiga per veure la tendència.</Empty>;
  const average = known.reduce((sum, value) => sum + value, 0) / known.length;
  const recent = known.slice(-3);
  const recentAverage = recent.reduce((sum, value) => sum + value, 0) / recent.length;
  const diff = recentAverage - average;
  const summary = Math.abs(diff) < 0.3
    ? "La fatiga dels últims 3 registres és similar a la mitjana dels últims 14 dies."
    : diff > 0
      ? "La fatiga dels últims 3 registres és més alta que la mitjana dels últims 14 dies."
      : "La fatiga dels últims 3 registres és més baixa que la mitjana dels últims 14 dies.";
  const missing = days.filter(({ entry }) => !entry).length;
  return (
    <figure className="trend">
      <div className="bars" role="img" aria-label={`Fatiga dels últims 14 dies. ${summary} ${missing} dies sense registre.`}>
        {days.map(({ date, entry }) => (
          <div key={date} className="bar-slot" title={`${formatShortDate(date)}: ${!entry ? "sense registre" : entry.values.fatigue ?? "sense resposta"}`}>
            {!entry
              ? <span className="bar bar-none" />
              : entry.values.fatigue == null
                ? <span className="bar bar-missing" />
                : <span className={`bar ${entry.worsening ? "bar-worse" : ""}`} style={{ height: `${12 + entry.values.fatigue * 28}%` }} />}
          </div>
        ))}
      </div>
      <figcaption>
        <p>{summary}</p>
        <p className="legend"><span className="key key-bar" /> Fatiga (0–3) <span className="key key-worse" /> Dia amb empitjorament <span className="key key-missing" /> Sense resposta <span className="key key-none" /> Sense registre</p>
        {missing > 0 && <p className="note">{missing} dels últims 14 dies no tenen registre: no es compten com a dies sense empitjorament.</p>}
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

export default function Diary({ catalog, onEdit, version, today }: { catalog: CatalogItem[]; onEdit: (date: string, entry: Daily | null) => void; version: number; today: string }) {
  const journal = useLoad(() => api<Journal>("/daily"), [version]);
  const forecast = useLoad(() => api<Forecast>("/predictions"), [version]);
  const label = (id: string) => catalog.find((item) => item.id === id)?.label ?? id;
  const answer = (id: string, value: number | null) => {
    const item = catalog.find((entry) => entry.id === id);
    return item ? valueLabel(item, value) ?? EMPTY : value ?? EMPTY;
  };
  const [shown, setShown] = useState(7);
  const closed = forecast.data?.pending.filter((window) => Date.parse(window.end_at) <= Date.now()) ?? [];

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Diari</h1>
        {journal.data && <p className="streak"><Flame size={18} aria-hidden="true" />Ratxa: {plural(journal.data.streak.current, "dia", "dies")} · millor {plural(journal.data.streak.best, "dia", "dies")}</p>}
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
            {forecast.data.outcomes.slice(0, 5).map((outcome) => (
              <OutcomeRow key={outcome.id} window={outcome} current={outcome.worsening} onSaved={() => void forecast.reload()} />
            ))}
          </ul>
        </Card>
      )}

      {journal.loading && !journal.data && <Loading />}
      {journal.error && <ErrorState message={journal.error} onRetry={journal.reload} />}
      {journal.data && (
        <>
          <Card title="Tendència de fatiga" className="trend-card"><Trend entries={journal.data.entries} today={today} /></Card>
          <Card title="Registres">
            {journal.data.entries.length === 0 ? <Empty>Encara no hi ha registres.</Empty> : (
              <ul className="entries">
                {journal.data.entries.slice(0, shown).map((entry) => (
                  <li key={entry.date} className="entry" data-testid={`diary-entry-${entry.date}`}>
                    <div className="entry-head">
                      <strong className="row" style={{ gap: ".4rem" }}><CalendarDays size={18} aria-hidden="true" />{formatShortDate(entry.date)}</strong>
                      <Button variant="ghost" onClick={() => onEdit(entry.date, entry)} aria-label={`Edita el registre del ${formatShortDate(entry.date)}`}><Pencil size={16} aria-hidden="true" />Edita</Button>
                    </div>
                    <p className="muted row" style={{ gap: ".35rem" }}>
                      {entry.worsening ? <TrendingUp size={16} aria-hidden="true" /> : <CheckCircle2 size={16} aria-hidden="true" />}
                      {entry.usual ? "Com sempre" : entry.worsening ? "Empitjorament indicat" : entry.worsening === false ? "Sense empitjorament" : "Empitjorament: no ho sé"}
                      {!entry.complete && " · incomplet"}
                    </p>
                    {(() => {
                      // Es mostren els valors que diuen alguna cosa; els «Cap»/«No» queden plegats però no s'amaguen.
                      const all = Object.entries(entry.values);
                      const shownValues = all.filter(([id, value]) => WELLBEING.has(id) || (value != null && value !== 0));
                      const quiet = all.filter((item) => !shownValues.includes(item));
                      const item = ([id, value]: [string, number | null]) => (
                        <li key={id}><span aria-hidden="true">{EMOJI[id] ?? "•"} </span><span>{label(id)}</span> <strong>{answer(id, value)}</strong></li>
                      );
                      return (
                        <>
                          <ul className="values">{shownValues.map(item)}</ul>
                          {quiet.length > 0 && (
                            <details className="values-quiet">
                              <summary>{quiet.length === 1 ? "1 resposta més sense canvis" : `${quiet.length} respostes més sense canvis`}</summary>
                              <ul className="values">{quiet.map(item)}</ul>
                            </details>
                          )}
                        </>
                      );
                    })()}
                  </li>
                ))}
              </ul>
            )}
            {journal.data.entries.length > shown && (
              <Button variant="secondary" className="btn-block" style={{ marginTop: ".75rem" }} onClick={() => setShown(shown + 14)}>Mostra’n més</Button>
            )}
          </Card>
        </>
      )}
      <ReportsList version={version} />
    </div>
  );
}

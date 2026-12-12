import { api } from "../api";
import { formatDate, formatDateTime, formatNumber, formatSigned } from "../format";
import type { EpisodeKind, Forecast, Prediction, Weather } from "../types";
import { Button, Card, ErrorState, Loading } from "../ui";
import { useLoad } from "../ui/useLoad";

const SOURCES: Record<Weather["source"], string> = {
  forecast: "Previsió",
  live: "Dades actuals",
  cache: "Previsió desada",
  synthetic: "Dades sintètiques de demostració",
  missing: "Sense dades meteorològiques",
};
const LEVELS = {
  insufficient: "Baixa",
  preliminary: "Preliminar",
  personal: "Amb ajust personal",
};
const TYPES: Record<EpisodeKind, string> = {
  relapse: "Brot (recaiguda)",
  pseudo: "Pseudobrot",
  fatigue: "Fluctuació de fatiga",
};

function EpisodeTypeBreakdown({ prediction }: { prediction: Prediction }) {
  // Only an explicit synthetic-demo response may display type probabilities.
  const simulated = prediction.type_scope === "synthetic_demo";
  const estimates = new Map(prediction.episode_types?.map(estimate => [estimate.id, estimate]));

  return (
    <Card title="Tipus d’episodi" testId="prediction-types">
      {simulated
        ? <p className="note">Desglossament de demostració fet amb etiquetes simulades.</p>
        : <p className="note">Sense estimació validada del tipus d’episodi.</p>}
      <ul className="episode-type-list">
        {(Object.keys(TYPES) as EpisodeKind[]).map(id => {
          const estimate = estimates.get(id);
          const hasValues = simulated && estimate?.probability != null && estimate.share != null;
          return (
            <li key={id} data-testid={`prediction-type-${id}`}>
              <h3>{TYPES[id]}</h3>
              {hasValues ? (
                <dl>
                  <div>
                    <dt>Probabilitat a 24 h</dt>
                    <dd>{formatNumber(estimate.probability, "%", 0)} · simulació</dd>
                  </div>
                  <div>
                    <dt>Proporció si hi ha empitjorament</dt>
                    <dd>{formatNumber(estimate.share, "%", 0)} · simulació</dd>
                  </div>
                </dl>
              ) : <p className="muted">No estimable</p>}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function WeatherBlock({ weather, timezone }: { weather: Weather | null; timezone: string }) {
  if (!weather || weather.source === "missing") {
    return <p className="note">Sense dades meteorològiques. Pots activar-les a Perfil amb una ciutat.</p>;
  }
  return (
    <div className="weather">
      <dl className="metrics">
        <div><dt>Temperatura</dt><dd>{formatNumber(weather.temperature_c, "°C")}</dd></div>
        <div><dt>Humitat</dt><dd>{formatNumber(weather.humidity_pct, "%", 0)}</dd></div>
        <div><dt>Pressió (nivell del mar)</dt><dd>{formatNumber(weather.pressure_hpa, "hPa", 0)}</dd></div>
        <div><dt>Canvi tèrmic</dt><dd>{formatSigned(weather.temperature_change_c, "°C")}</dd></div>
      </dl>
      <dl className="facts">
        <div><dt>Origen</dt><dd>{SOURCES[weather.source]}
          {weather.provider && <> · {weather.provider.startsWith("Open-Meteo")
            ? <a href="https://open-meteo.com/">{weather.provider}</a> : weather.provider}</>}
        </dd></div>
        <div><dt>Emissió</dt><dd>{formatDateTime(weather.issued_at, timezone)}</dd></div>
        <div><dt>Vigència</dt><dd>{formatDateTime(weather.valid_from, timezone)} – {formatDateTime(weather.valid_to, timezone)}</dd></div>
      </dl>
    </div>
  );
}

export default function Today({ today, timezone, onCheckin, onEpisodes, onDiary, version }: {
  today: string;
  timezone: string;
  onCheckin: () => void;
  onEpisodes: () => void;
  onDiary: () => void;
  version: number;
}) {
  const { data, error, loading, reload } = useLoad(signal => api<Forecast>("/predictions", { signal }), [version, today]);
  const prediction = error ? null : data?.current;

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Avui</h1>
        <p className="muted">{formatDate(today)}</p>
      </header>

      {loading && !data && <Loading label="Calculant l’estimació…" />}
      {error && <ErrorState message={error} onRetry={reload} />}
      {prediction && (
        <Card className="prediction" testId="prediction-card" title="Pròximes 24 hores">
          <p className="disclaimer" data-testid="prediction-disclaimer">{prediction.disclaimer || "Estimació experimental — model simulat, no validat clínicament"}</p>
          {prediction.score == null ? (
            <p className="missing-score">Sense estimació</p>
          ) : (
            <div className="score">
              <span className="score-label">Probabilitat experimental d’empitjorament autodeclarat</span>
              <span className="score-value" data-testid="prediction-score">{prediction.score}<small> %</small></span>
              <div className="meter" role="meter" aria-label="Probabilitat experimental" aria-valuenow={prediction.score}
                aria-valuemin={0} aria-valuemax={100}>
                <span style={{ width: `${prediction.score}%` }} />
              </div>
            </div>
          )}
          <dl className="facts">
            <div data-testid="prediction-confidence">
              <dt>Suficiència de les dades</dt>
              <dd data-testid="prediction-evidence">
                {LEVELS[prediction.data_sufficiency.level]}
                {prediction.data_sufficiency.level === "insufficient" && prediction.score != null && " · estimació de referència"}
              </dd>
              <dd>{formatNumber(prediction.data_sufficiency.coverage * 100, "%", 0)} dels darrers set dies amb registre</dd>
            </div>
            <div>
              <dt>Finestra de seguiment</dt>
              <dd>{prediction.target_window ? `${formatDateTime(prediction.target_window.start_at, timezone)} – ${formatDateTime(prediction.target_window.end_at, timezone)}` : "Encara sense finestra de seguiment"}</dd>
            </div>
            <div><dt>Emesa</dt><dd data-testid="prediction-issued">{formatDateTime(prediction.generated_at, timezone)}</dd></div>
          </dl>
          {prediction.factors.length > 0 && (
            <details className="details-toggle">
              <summary>Factors del model</summary>
              <ul className="factors">
                {prediction.factors.slice(0, 3).map((factor) => (
                  <li key={factor.id}>
                    <span>{factor.label}</span>
                    <strong aria-label={`Contribució en logit: ${formatSigned(factor.contribution, "", 2)}`}>
                      {formatSigned(factor.contribution, "", 2)}
                    </strong>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {prediction.missing_inputs.length > 0 && (
            <details className="details-toggle">
              <summary>Dades que falten ({prediction.missing_inputs.length})</summary>
              <ul>{prediction.missing_inputs.map(input => <li key={input}>{input}</li>)}</ul>
            </details>
          )}
        </Card>
      )}
      <Card className="cta">
        <div className="row">
          <Button data-testid="checkin-open" onClick={onCheckin}>Registre d’avui</Button>
          <Button variant="secondary" data-testid="episodes-open" onClick={onEpisodes}>Episodis</Button>
        </div>
      </Card>
      {prediction && <EpisodeTypeBreakdown prediction={prediction} />}
      {prediction && <Card title="Meteorologia"><WeatherBlock weather={prediction.weather} timezone={timezone} /></Card>}

      {prediction && data && data.pending.length > 0 && (
        <Card className="cta">
          <p>Tens {data.pending.length === 1 ? "una finestra tancada" : `${data.pending.length} finestres tancades`} per confirmar. Així el model aprèn de tu.</p>
          <Button variant="secondary" onClick={onDiary}>Confirma-ho a Diari</Button>
        </Card>
      )}

    </div>
  );
}

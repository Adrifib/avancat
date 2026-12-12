import { api } from "../api";
import { formatDate, formatDateTime, formatNumber, formatSigned, formatTime, plural } from "../format";
import type { ConfidenceLevel, Daily, EpisodeType, Forecast, Weather } from "../types";
import { Button, Card, ErrorState, Loading } from "../ui";
import { useLoad } from "../ui/useLoad";

const SOURCES: Record<Weather["source"], string> = {
  forecast: "Previsió",
  live: "Dades actuals",
  cache: "Previsió desada",
  synthetic: "Dades sintètiques de demostració",
  missing: "Sense dades meteorològiques",
};
const LEVELS = { insufficient: "Dades insuficients", preliminary: "Estimació preliminar", personal: "Ajustada a tu" };

const CONFIDENCE: Record<ConfidenceLevel, string> = { low: "baixa", medium: "mitjana", high: "alta" };

export function EpisodeTypes({ types }: { types: EpisodeType[] }) {
  if (types.length === 0) return null;
  const [main, ...rest] = types;
  return (
    <section className="types" data-testid="prediction-types" aria-labelledby="types-title">
      <h3 id="types-title">Tipus d’episodi més probable</h3>
      <div className="type-main" data-testid={`type-${main.id}`}>
        <p className="type-name"><strong>{main.label}</strong></p>
        <p>
          <span className="type-share">{main.share} %</span> dels empitjoraments previstos
          · {main.probability} % en 24 h
        </p>
        <p className="muted">Confiança {CONFIDENCE[main.confidence_level]} ({main.confidence}/100)</p>
      </div>
      <ul className="type-others">
        {rest.map((item) => (
          <li key={item.id} data-testid={`type-${item.id}`}>
            {item.label}: {item.share} % · {item.probability} % en 24 h · confiança {CONFIDENCE[item.confidence_level]} ({item.confidence}/100)
          </li>
        ))}
      </ul>
      <p className="note">Tipus segons la literatura clínica sobre EM; s’ajusta amb la teva enquesta inicial i els episodis del teu diari. No és un diagnòstic.</p>
    </section>
  );
}

function band(score: number) {
  const tone = score >= 67 ? "high" : score >= 34 ? "mid" : "low";
  return { label: "Estimació de probabilitat d’un empitjorament autodeclarat en les pròximes 24 h", tone };
}

export function WeatherBlock({ weather }: { weather: Weather | null }) {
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
      <p className="note">
        Origen: {SOURCES[weather.source]}{weather.provider ? ` · ${weather.provider}` : ""}.
        {weather.valid_from && <> Vigència: {formatDateTime(weather.valid_from)} – {formatDateTime(weather.valid_to)}.</>}
      </p>
    </div>
  );
}

export default function Today({ today, onCheckin, onEpisodes, onDiary, entryToday }: {
  today: string;
  onCheckin: () => void;
  onEpisodes: () => void;
  onDiary: () => void;
  entryToday: Daily | null;
}) {
  const { data, error, loading, reload } = useLoad(() => api<Forecast>("/predictions"), [entryToday?.updated_at]);
  const prediction = data?.current;

  return (
    <div className="screen">
      <header className="screen-head">
        <h1>Avui</h1>
        <p className="muted">{formatDate(today)}</p>
      </header>

      <Card className="cta">
        <p>{entryToday ? "Ja tens el registre d’avui. El pots revisar quan vulguis." : "Encara no has fet el registre d’avui. Són entre 4 i 6 preguntes."}</p>
        <div className="row">
          <Button data-testid="checkin-open" onClick={onCheckin}>{entryToday ? "Revisa el registre" : "Fes el registre"}</Button>
          <Button variant="secondary" onClick={onEpisodes}>Episodis</Button>
        </div>
      </Card>

      {loading && !data && <Loading label="Calculant l’estimació…" />}
      {error && <ErrorState message={error} onRetry={reload} />}
      {prediction && (
        <Card className="prediction" testId="prediction-card" title="Pròximes 24 hores">
          <p className="disclaimer" data-testid="prediction-disclaimer">{prediction.disclaimer || "Estimació experimental — model simulat, no validat clínicament"}</p>
          {prediction.score == null ? (
            <p data-testid="prediction-empty"><strong>Sense estimació.</strong> Encara no hi ha prou registres; això no vol dir un risc del 0 %. Continua amb el registre diari.</p>
          ) : (
            <div className={`score score-${band(prediction.score).tone}`}>
              <span className="score-value" aria-label={`${prediction.score} per cent`}>{prediction.score}<small> %</small></span>
              <span className="score-label">{band(prediction.score).label}</span>
              <div className="meter" role="img" aria-label={`Puntuació ${prediction.score} de 100`}>
                <span style={{ width: `${prediction.score}%` }} />
              </div>
              {prediction.confidence && (
                <span className="score-confidence" data-testid="prediction-confidence">
                  Confiança {CONFIDENCE[prediction.confidence.level]} ({prediction.confidence.value}/100)
                </span>
              )}
            </div>
          )}
          {prediction.score != null && <EpisodeTypes types={prediction.episode_types ?? []} />}
          <dl className="facts">
            <div><dt>Finestra</dt><dd>{prediction.target_window ? `${formatDateTime(prediction.target_window.start_at)} – ${formatDateTime(prediction.target_window.end_at)}` : "—"}</dd></div>
            <div><dt>Emesa</dt><dd>{formatTime(prediction.generated_at)}</dd></div>
            <div><dt>Dades</dt><dd>{LEVELS[prediction.data_sufficiency.level]} · {Math.round(prediction.data_sufficiency.coverage * 100)}% dels últims 7 dies amb registre · {plural(prediction.data_sufficiency.label_count, "confirmació", "confirmacions")}</dd></div>
          </dl>
          {prediction.factors.length > 0 && (
            <>
              <h3>Què hi influeix</h3>
              <ul className="factors">
                {prediction.factors.map((factor) => (
                  <li key={factor.id}>
                    <span aria-hidden="true" className={factor.contribution >= 0 ? "up" : "down"}>{factor.contribution >= 0 ? "▲" : "▼"}</span>
                    {factor.label} <span className="muted">({factor.contribution >= 0 ? "augmenta l’estimació" : "redueix l’estimació"})</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {prediction.missing_inputs.length > 0 && <p className="note">{plural(prediction.missing_inputs.length, "entrada", "entrades")} sense dades recents.</p>}
          <h3>Meteorologia</h3>
          <WeatherBlock weather={prediction.weather} />
        </Card>
      )}

      {data && data.pending.length > 0 && (
        <Card className="cta">
          <p>Tens {data.pending.length === 1 ? "una finestra tancada" : `${data.pending.length} finestres tancades`} per confirmar. Així el model aprèn de tu.</p>
          <Button variant="secondary" onClick={onDiary}>Confirma-ho a Diari</Button>
        </Card>
      )}

      <p className="note safety">Si notes un empitjorament important o que no passa, contacta amb el teu equip sanitari. En una emergència a Espanya, truca al 112.</p>
    </div>
  );
}

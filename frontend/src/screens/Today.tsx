import {
  Activity, CalendarCheck, Cloud, CloudSun, Contrast, Database, FlaskConical, Flame, HeartPulse, Info, ShieldCheck, Sparkles, Sun,
  ThermometerSun, TrendingDown, TrendingUp, Zap,
} from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api";
import CareCard from "../features/care/CareCard";
import { formatDateTime, formatLongDate, formatNumber, formatSigned, formatTime, plural } from "../format";
import type { CatalogItem, ConfidenceLevel, Daily, EpisodeType, Forecast, Session, TypeScope, Weather } from "../types";
import { Button, ErrorState, Loading } from "../ui";
import Gauge from "../ui/Gauge";
import { useLoad } from "../ui/useLoad";
import CheckinForm from "./CheckinForm";
import { diseaseLabel, diseaseOf, eventWords } from "../diseases";

const SOURCES: Record<Weather["source"], string> = {
  forecast: "Previsió",
  live: "Dades actuals",
  cache: "Previsió desada",
  synthetic: "Dades sintètiques de demostració",
  missing: "Sense dades meteorològiques",
};
const LEVELS = { insufficient: "Dades insuficients", preliminary: "Estimació preliminar", personal: "Ajustada a tu" };
const INDEX_LEVELS = { insufficient: "Dades insuficients", preliminary: "Índex preliminar", personal: "Índex ajustat a tu" };

const CONFIDENCE: Record<ConfidenceLevel, string> = { low: "baixa", medium: "mitjana", high: "alta" };
function derivedConfidence(data: { level: string; coverage: number; label_count: number }): { level: ConfidenceLevel } {
  if (data.level === "personal" && data.coverage >= 0.7) return { level: "high" };
  if (data.level !== "insufficient" && data.coverage >= 0.5) return { level: "medium" };
  return { level: "low" };
}
const CONFIDENCE_DOTS: Record<ConfidenceLevel, number> = { low: 1, medium: 2, high: 3 };
const CONFIDENCE_HELP: Record<ConfidenceLevel, string> = {
  low: "Encara tenim poques dades teves: pren la xifra com una orientació aproximada.",
  medium: "La xifra és orientativa: és una estimació d’un prototip no validat.",
  high: "Hi ha prou registres teus, però continua sent una estimació, no una certesa.",
};

const TYPE_NAMES: Record<EpisodeType["id"], [string, string]> = {
  relapse: ["brot anotat", "brots anotats"],
  pseudo: ["pseudobrot anotat", "pseudobrots anotats"],
  fatigue: ["fluctuació de fatiga anotada", "fluctuacions de fatiga anotades"],
};

/** Breakdown by episode type. Only a simulated reference in explicit demo accounts; never a diagnosis. */
export function EpisodeTypes({ types, scope }: { types: EpisodeType[]; scope: TypeScope | undefined }) {
  if (types.length === 0) return null;
  const reported = types.filter((item) => item.diary_episodes > 0);
  const diary = reported.length > 0 && (
    <p className="note" style={{ margin: 0 }} data-testid="types-diary">
      Al teu diari, segons valoracions professionals que has anotat: {reported.map((item) => plural(item.diary_episodes, ...TYPE_NAMES[item.id])).join(", ")}.
    </p>
  );
  const simulated = scope === "synthetic_demo" && types.every((item) => item.share != null && item.probability != null);
  if (!simulated) {
    return (
      <section className="card types" data-testid="prediction-types" aria-labelledby="types-title">
        <h2 className="section-title" id="types-title"><Sparkles size={20} aria-hidden="true" />Tipus d’episodi</h2>
        <p data-testid="types-unavailable"><strong>No estimable.</strong> Encara no hi ha cap model de tipus validat, així que no et mostrem percentatges per tipus. La probabilitat d’empitjorament de dalt no canvia.</p>
        <ul className="type-others">
          {types.map((item) => <li key={item.id} data-testid={`type-${item.id}`}><strong>{item.label}</strong>: sense estimació</li>)}
        </ul>
        {diary}
        <p className="note" style={{ margin: 0 }}>Si el teu equip sanitari t’ha dit de quin tipus era un episodi, pots anotar-ho a «Registrar un empitjorament». No és un diagnòstic de l’app.</p>
      </section>
    );
  }
  const [main, ...rest] = [...types].sort((a, b) => (b.share ?? 0) - (a.share ?? 0));
  return (
    <section className="card types" data-testid="prediction-types" aria-labelledby="types-title">
      <h2 className="section-title" id="types-title"><Sparkles size={20} aria-hidden="true" />Tipus d’episodi (simulació de demo)</h2>
      <div className="type-main" data-testid={`type-${main.id}`}>
        <p className="type-name"><strong>{main.label}</strong></p>
        <p>
          <span className="type-share">{main.share} %</span> dels empitjoraments simulats · {main.probability} % en 24 h
        </p>
        <p>Evidència {CONFIDENCE[main.confidence_level]}</p>
      </div>
      <ul className="type-others">
        {rest.map((item) => (
          <li key={item.id} data-testid={`type-${item.id}`}>
            <strong>{item.label}</strong>: {item.share} % · {item.probability} % en 24 h · evidència {CONFIDENCE[item.confidence_level]}
          </li>
        ))}
      </ul>
      {diary}
      <p className="note" style={{ margin: 0 }} data-testid="types-simulated">Repartiment d’etiquetes fictícies generat per a la demostració. No és una freqüència real en persones amb EM ni un diagnòstic.</p>
    </section>
  );
}

/** Words for the estimate. Calm wording: no alarm colours, no false precision. */
function band(score: number) {
  if (score >= 67) return { word: "elevada", Icon: Cloud, hint: "Pot ser un bon dia per planificar amb calma i reservar estones de descans." };
  if (score >= 34) return { word: "moderada", Icon: CloudSun, hint: "Escolta el teu cos i dosifica l’energia." };
  return { word: "baixa", Icon: Sun, hint: "Els teus registres no mostren grans canvis. Si notes símptomes nous o més forts, consulta el teu equip." };
}

export function WeatherBlock({ weather }: { weather: Weather | null }) {
  if (!weather || weather.source === "missing") {
    return <p className="note" style={{ margin: 0 }}>Sense dades meteorològiques. Pots activar-les a Perfil amb una ciutat o la teva ubicació aproximada.</p>;
  }
  return (
    <div className="weather">
      <dl className="metrics">
        <div><dt>Temperatura</dt><dd>{formatNumber(weather.temperature_c, "°C")}</dd></div>
        <div><dt>Màxima (24 h)</dt><dd>{formatNumber(weather.temperature_max_c, "°C")}</dd></div>
        <div><dt>Mínima (24 h)</dt><dd>{formatNumber(weather.temperature_min_c, "°C")}</dd></div>
        <div><dt>Humitat</dt><dd>{formatNumber(weather.humidity_pct, "%", 0)}</dd></div>
        <div><dt>Pressió (nivell del mar)</dt><dd>{formatNumber(weather.pressure_hpa, "hPa", 0)}</dd></div>
        <div><dt>Canvi tèrmic</dt><dd>{formatSigned(weather.temperature_change_c, "°C")}</dd></div>
      </dl>
      <p className="note" style={{ margin: 0 }}>
        Origen: {SOURCES[weather.source]}{weather.provider ? ` · ${weather.provider}` : ""}.
        {weather.valid_from && <> Vigència: {formatDateTime(weather.valid_from)} – {formatDateTime(weather.valid_to)}.</>}
      </p>
    </div>
  );
}

function greeting() {
  const hour = new Date().getHours();
  return hour < 6 ? "Bona nit" : hour < 14 ? "Bon dia" : hour < 21 ? "Bona tarda" : "Bona nit";
}

export default function Today({ session, catalog, streak, onEpisodes, onDiary, onSaved, entryToday, formKey, voiceAvailable, listening, version }: {
  session: Session;
  catalog: CatalogItem[];
  streak: number | null;
  onEpisodes: (crisis?: boolean) => void;
  onDiary: () => void;
  onSaved: (entry: Daily) => void;
  entryToday: Daily | null;
  formKey: number;
  voiceAvailable: boolean;
  listening: boolean;
  /** Changes when an episode or a past day is saved, so the forecast is asked again. */
  version: number;
}) {
  const { data, error, loading, reload } = useLoad(() => api<Forecast>("/predictions"), [entryToday?.updated_at, version]);
  const prediction = data?.current;
  // While the assistant listens, keep the daily options in view: they tell what can be said.
  // Runs again when the forecast arrives, because it pushes the options down.
  useEffect(() => {
    if (listening) document.getElementById("registre")?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [listening, prediction]);
  const firstName = session.user.name && session.user.name !== "Sense nom" ? session.user.name.split(" ")[0] : null;
  const disease = diseaseOf(session.profile) ?? "ms";
  const [accessible, setAccessible] = useState(false);
  const ms = disease === "ms";
  const words = eventWords(disease);
  // Fora de l'EM la xifra és un índex experimental de tendència (mai una probabilitat) i s'amaga si falten dades.
  const hidden = !ms && prediction?.data_sufficiency.level === "insufficient";
  const level = prediction?.score != null && !hidden ? band(prediction.score) : null;
  // La confiança es mostra sempre: si el servidor no l'envia, es deriva de la suficiència de dades.
  const confidence = prediction ? prediction.confidence ?? derivedConfidence(prediction.data_sufficiency) : null;

  return (
    <div className={`screen today${listening ? " today-listening" : ""}${accessible ? " today-accessible" : ""}`}>
      {/* 1. Identitat */}
      <header className="today-top">
        <div className="welcome-brand">
          <span className="brand-mark" aria-hidden="true" style={{ width: 40, height: 40, borderRadius: 13 }}><HeartPulse size={22} /></span>
          <p className="brand">demà, millor<span className="brand-dot">.</span></p>
        </div>
        {/* Només canvia l'aspecte d'Avui (contrast i mida del text): cap dada ni cap formulari es reinicia. */}
        <div className="today-actions">
          <button type="button" className="reading-toggle" aria-pressed={accessible} data-testid="reading-toggle"
            title={accessible ? "Torna a l’aspecte habitual" : "Més contrast i text una mica més gran"}
            onClick={() => setAccessible((active) => !active)}>
            <Contrast size={18} aria-hidden="true" /><span>Mode accessible</span>
          </button>
          {streak != null && (
            <span className="streak" data-testid="today-streak" role="img"
              aria-label={`Ratxa: ${plural(streak, "dia seguit", "dies seguits")} amb registre`}>
              <Flame size={18} aria-hidden="true" />{streak}
            </span>
          )}
        </div>
      </header>

      {/* 2. Salutació */}
      <div className="greeting">
        <div>
          <p className="today-date">{formatLongDate(session.today)}</p>
          <h1>{greeting()}{firstName ? `, ${firstName}` : ""}!</h1>
        </div>
      </div>

      {loading && !data && <Loading label="Calculant l’estimació…" />}
      {error && <ErrorState message={error} onRetry={reload} />}

      {prediction && (
        <>
          {/* 3–4. Targeta Blue Serenity amb l'indicador semicircular */}
          <section className="forecast" data-testid="prediction-card" aria-labelledby="forecast-title">
            <div className="forecast-head">
              <div>
                <h2 className="forecast-title" id="forecast-title">{ms ? "La teva previsió per demà" : "La teva tendència recent"}</h2>
                {ms && prediction.target_window && (
                  <p className="forecast-window">Pròximes 24 h · fins {formatDateTime(prediction.target_window.end_at)}</p>
                )}
                {!ms && (
                  <p className="forecast-window" data-testid="prediction-index-window">
                    Calculat el {formatDateTime(prediction.target_window?.start_at ?? prediction.generated_at)}
                    {prediction.target_window && <> · es manté fins al {formatDateTime(prediction.target_window.end_at)}, quan es tornarà a calcular amb el diari</>}
                  </p>
                )}
                {!prediction.target_window && !entryToday && (!ms || prediction.data_sufficiency.level !== "insufficient") && (
                  <p className="forecast-window" data-testid="prediction-needs-checkin">{ms ? "Fes el registre d'avui per fixar la previsió." : "Fes el registre d'avui per actualitzar l'índex."}</p>
                )}
              </div>
            </div>
            {!ms && (
              <p className="banner" role="note" data-testid="prediction-trend-notice" style={{ margin: 0 }}>
                <strong>Índex experimental de tendència, no una probabilitat.</strong> Per a {diseaseLabel(disease)} només mesura si els teus símptomes han empitjorat en els últims dies segons el teu diari. No està validat clínicament i no fa diagnòstics.
              </p>
            )}
            {ms ? <>
            <p className="forecast-window" style={{ margin: 0 }} data-testid="prediction-what-short">
              Estimació (no validada) de la possibilitat que en les pròximes 24 h estiguis <strong>clarament pitjor que un dia habitual</strong>: un brot, un pseudobrot o una fatiga extrema.
            </p>
            <details className="forecast-what" data-testid="prediction-what">
              <summary>Què predim exactament?</summary>
              <ul>
                <li><strong>Brot:</strong> signes neurològics nous o molt més forts durant més de 24 h (pèrdua de visió, de força, d’equilibri, formigueig…).</li>
                <li><strong>Pseudobrot:</strong> els símptomes de sempre empitjoren unes hores per calor, febre, infecció o estrès.</li>
                <li><strong>Fatiga extrema o empitjorament general:</strong> més fatiga, dolor, rigidesa o dificultat per concentrar-te del que és habitual per a tu.</li>
              </ul>
              <p style={{ margin: ".4rem 0 0" }}>La xifra no diu quin dels tres serà. El tipus només es mostra a sota quan es pot estimar. L’estimació aprèn de les finestres que confirmes a Diari.</p>
            </details>
            </> : (
              <details className="forecast-what" data-testid="prediction-what">
                <summary>Què indica aquest índex?</summary>
                <p style={{ margin: ".4rem 0 0" }}>Compara els registres del diari dels últims 3 dies amb els dies anteriors i amb el teu nivell de les setmanes passades. Només compta l’empitjorament: 0 vol dir que no se n’ha detectat cap (també si has millorat) i 100, l’empitjorament més gran que pot mesurar l’escala. Es calcula un cop i es manté 24 hores. No és una probabilitat ni un diagnòstic, i no distingeix tipus d’episodi. Si notes un {words.name}, anota-ho i parla-ho amb el teu equip sanitari.</p>
              </details>
            )}
            {data?.recent_crisis && (
              <p className="banner" role="alert" data-testid="prediction-crisis" style={{ margin: ".75rem 0 0" }}>
                <strong>{ms ? "Has marcat un possible brot." : `Has marcat un possible ${words.name}.`}</strong> Aquesta xifra no el té en compte: contacta amb el teu equip mèdic.
              </p>
            )}
            {prediction.score == null || !level ? (
              <p className="forecast-empty" data-testid="prediction-empty"><strong>{ms ? "Sense estimació." : "Sense índex."}</strong> {ms
                ? "Encara no hi ha prou registres; això no vol dir un risc del 0\u00a0%. Continua amb el registre diari."
                : !entryToday
                  ? "Falta el registre d’avui: l’índex necessita la resposta d’avui i la d’almenys un altre dia recent. No mostrem cap xifra fins aleshores."
                  : "Encara no hi ha prou registres; no mostrem cap xifra fins que n’hi hagi. Continua amb el registre diari."}</p>
            ) : (
              <>
                <Gauge value={prediction.score}
                  label={ms
                    ? `Probabilitat estimada d’empitjorament en les pròximes 24 hores: ${prediction.score} per cent, ${level.word}.`
                    : `Índex experimental de tendència dels teus registres recents: ${prediction.score} sobre 100. No és una probabilitat ni una previsió.`}
                  caption={ms ? "probabilitat estimada" : "índex de tendència"} unit={ms ? "%" : "/100"} />
                {ms ? (
                  <div style={{ textAlign: "center" }}>
                    <span className="level-pill"><level.Icon size={18} aria-hidden="true" />Probabilitat {level.word}</span>
                    {/* Amb un possible brot recent no es mostra cap frase sobre el dia: mana l'avís. */}
                    {!data?.recent_crisis && <p style={{ margin: ".5rem 0 0", fontSize: ".9375rem" }}>{level.hint}</p>}
                  </div>
                ) : (
                  /* Fora de l'EM no hi ha bandes ni consells: només què vol dir l'escala. */
                  <p style={{ textAlign: "center", margin: ".25rem 0 0", fontSize: ".9375rem" }} data-testid="prediction-index-scale">
                    0 = cap empitjorament detectat respecte dels dies anteriors (també si has millorat) · 100 = l’empitjorament més gran de l’escala. No és una probabilitat ni un diagnòstic.
                  </p>
                )}
                {confidence && (
                  <p className="confidence" data-testid="prediction-confidence">
                    <ShieldCheck size={18} aria-hidden="true" />
                    <span>Evidència {CONFIDENCE[confidence.level]}</span>
                    <span className="confidence-dots" aria-hidden="true">
                      {[1, 2, 3].map((dot) => <i key={dot} className={dot <= CONFIDENCE_DOTS[confidence!.level] ? "on" : ""} />)}
                    </span>
                  </p>
                )}
              </>
            )}
            <p style={{ textAlign: "center", margin: 0 }}>
              <span className="disclaimer" data-testid="prediction-disclaimer"><FlaskConical size={14} aria-hidden="true" />
                {prediction.disclaimer || (ms ? "Estimació experimental — model simulat, no validat clínicament" : "Índex experimental — no validat clínicament")}</span>
            </p>
          </section>

        </>
      )}

      {/* Marcar un possible brot: visible sempre, just després de la previsió. */}
      <section className="card brot-card" aria-labelledby="brot-card-title" data-testid="brot-card">
        <h2 id="brot-card-title" className="section-title"><Zap size={20} aria-hidden="true" />{ms ? "Tens signes nous?" : "Notes un canvi important?"}</h2>
        <p style={{ margin: 0 }}>{ms
          ? "Si notes alguna cosa nova o molt més forta que dura més de 24 hores (visió, força, equilibri, formigueig…), marca-ho com a possible brot. Hi indiques els signes i què et passa; es genera un informe del brot i pots avisar el teu equip pel xat."
          : `${words.hint} Hi indiques què ha canviat; es genera un informe de l’episodi i pots avisar el teu equip pel xat.`}</p>
        <Button data-testid="crisis-open" onClick={() => onEpisodes(true)}><Zap size={20} aria-hidden="true" />{words.button}</Button>
      </section>

      {/* Equip sanitari: després de la previsió, abans del registre. */}
      <CareCard />

      {/* 7–8. Registre diari per categories i botó de desar */}
      <section className="log" aria-labelledby="log-title" id="registre">
        <div className="log-head">
          <h2 id="log-title">Com et trobes avui?</h2>
          {entryToday ? <span className="log-done"><CalendarCheck size={18} aria-hidden="true" />Fet avui</span> : <span className="muted">20–30 s</span>}
        </div>
        <p className="muted" style={{ marginTop: ".25rem" }}>Toca els símptomes que vulguis registrar.</p>
        {catalog.length > 0
          ? <CheckinForm key={`${session.today}:${formKey}`} session={session} catalog={catalog} date={session.today} existing={entryToday} onSaved={onSaved} textAssistant={!voiceAvailable} />
          : <Loading label="Preparant el registre…" />}
      </section>

      {prediction && (
        <>
          {/* 6. Factors explicatius */}
          {prediction.factors.length > 0 && !hidden && (
            <section className="card" aria-labelledby="factors-title">
              <h2 className="section-title" id="factors-title"><Info size={20} aria-hidden="true" />Què hi influeix</h2>
              <ul className="factors">
                {prediction.factors.map((factor) => {
                  const up = factor.contribution >= 0;
                  return (
                    <li key={factor.id} className="factor">
                      <span className="icon-bubble" aria-hidden="true">{up ? <TrendingUp size={18} /> : <TrendingDown size={18} />}</span>
                      <span className="factor-text"><strong>{factor.label}</strong><span>{ms ? (up ? "augmenta l’estimació" : "redueix l’estimació") : (up ? "puja l’índex" : "baixa l’índex")}</span></span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {ms && <EpisodeTypes types={prediction.episode_types ?? []} scope={prediction.type_scope} />}

          {/* 6. Incertesa i caràcter experimental */}
          <section className="card uncertainty" aria-labelledby="uncertainty-title" data-testid="prediction-uncertainty">
            <h2 className="section-title" id="uncertainty-title" style={{ marginBottom: ".25rem" }}><FlaskConical size={20} aria-hidden="true" />{ms ? "Com llegir aquesta estimació" : "Com llegir aquest índex"}</h2>
            <div className="uncertainty-row">
              <span className="icon-bubble" aria-hidden="true"><ShieldCheck size={18} /></span>
              <p data-testid="prediction-reading">{ms
                ? (confidence ? CONFIDENCE_HELP[confidence.level] : "És una orientació aproximada, no una certesa.")
                : hidden
                  ? "Encara no hi ha prou registres: no mostrem cap xifra ni cap nivell d’evidència."
                  : "És un índex orientatiu i retrospectiu: compara els teus registres recents amb el teu dia habitual i no preveu el que passarà."}</p>
            </div>
            <div className="uncertainty-row">
              <span className="icon-bubble" aria-hidden="true"><FlaskConical size={18} /></span>
              <p>{ms
                ? "Model experimental amb dades simulades. No fa diagnòstics ni substitueix el teu equip sanitari."
                : "Índex experimental calculat només amb el teu diari, pendent de validació clínica. No fa diagnòstics ni substitueix el teu equip sanitari."}</p>
            </div>
            <div className="uncertainty-row">
              <span className="icon-bubble" aria-hidden="true"><Database size={18} /></span>
              <p>{(ms ? LEVELS : INDEX_LEVELS)[prediction.data_sufficiency.level]} · {Math.round(prediction.data_sufficiency.coverage * 100)} % dels últims 7 dies amb registre · {plural(prediction.data_sufficiency.label_count, "confirmació", "confirmacions")}.</p>
            </div>
            <details className="more">
              <summary><ThermometerSun size={18} aria-hidden="true" />Meteorologia i detalls</summary>
              <WeatherBlock weather={prediction.weather} />
              <dl className="facts">
                {ms && <div><dt>Finestra</dt><dd>{prediction.target_window ? `${formatDateTime(prediction.target_window.start_at)} – ${formatDateTime(prediction.target_window.end_at)}` : "—"}</dd></div>}
                <div><dt>Emesa</dt><dd>{ms ? formatTime(prediction.generated_at) : formatDateTime(prediction.generated_at)}</dd></div>
              </dl>
              {prediction.missing_inputs.length > 0 && <p className="note" style={{ margin: 0 }}>{plural(prediction.missing_inputs.length, "entrada", "entrades")} sense dades recents.</p>}
            </details>
          </section>
        </>
      )}

      {/* 9. Episodis d'empitjorament */}
      <div className="row">
        <Button variant="secondary" data-testid="episodes-open" onClick={() => onEpisodes()}><Activity size={20} aria-hidden="true" />Registrar un empitjorament</Button>
      </div>

      {data && data.pending.length > 0 && (
        <section className="card">
          <p>Tens {data.pending.length === 1 ? "una finestra tancada" : `${data.pending.length} finestres tancades`} per confirmar. {ms ? "Així el model aprèn de tu." : "Les respostes ajudaran a avaluar l’índex; no en canvien el càlcul."}</p>
          <Button variant="secondary" onClick={onDiary}>Confirma-ho a Diari</Button>
        </section>
      )}

      <p className="note safety"><Info size={18} aria-hidden="true" /><span>Si notes un empitjorament important o que no passa, contacta amb el teu equip sanitari. En una emergència a Espanya, truca al 112.</span></p>
    </div>
  );
}

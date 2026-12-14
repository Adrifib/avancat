import { CalendarDays, CheckCircle2, Gamepad2, Play, Trophy } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../../api";
import { formatShortDate, plural } from "../../format";
import type { Journal } from "../../types";
import { Card, Empty, ErrorState, Loading } from "../../ui";
import { useBack } from "../../ui/useBack";
import { useLoad } from "../../ui/useLoad";
import "./Progress.css";
import Cover from "./Cover";
import GameRoom from "./GameRoom";
import Scores from "./Scores";
import { attemptsText, dailyGame, gameIds, games, type Game, type Overview, type Selection } from "./games";
import "./Arcade.css";

const MILESTONES = [1, 3, 7];

async function loadProgress(today: string) {
  const { entries, streak } = await api<Journal>("/daily");
  return {
    streak,
    completedDays: entries.filter((entry) => entry.complete).length,
    todayComplete: entries.find((entry) => entry.date === today)?.complete,
  };
}

function JournalProgress({ today }: { today: string }) {
  const { data, error, loading, reload } = useLoad(() => loadProgress(today), [today]);
  const next = data ? MILESTONES.find((days) => data.completedDays < days) : undefined;

  return (
    <>
      <h2 className="arcade-section">El teu diari</h2>
      <p className="gamification-rest">Pots fer descansos i reprendre el registre quan et vagi bé.</p>
      {loading && <Loading label="Carregant el progrés…" />}
      {error && <ErrorState message="No s’ha pogut carregar el progrés." onRetry={reload} />}
      {data && !error && !loading && (
        <>
          <Card className="gamification-streak" title="Ratxes de registre">
            <dl className="gamification-stats">
              <div><dt>Actual</dt><dd data-testid="progress-current">{plural(data.streak.current, "dia", "dies")}</dd></div>
              <div><dt>Millor</dt><dd data-testid="progress-best">{plural(data.streak.best, "dia", "dies")}</dd></div>
            </dl>
            <p className="gamification-today" role="status" data-testid="progress-today">
              {data.todayComplete === true ? "Registre d’avui complet. Un pas més!"
                : data.todayComplete === false ? "El registre d’avui està incomplet. Pots reprendre’l quan et vagi bé."
                : "Avui encara no hi ha cap registre."}
            </p>
          </Card>
          <Card className="gamification-milestones" title="Fites personals">
            <p className="gamification-total" data-testid="progress-total">
              {plural(data.completedDays, "dia", "dies")} amb registre complet
            </p>
            {data.completedDays === 0 && (
              <div data-testid="progress-empty"><Empty>El primer registre complet serà la teva primera fita.</Empty></div>
            )}
            {next !== undefined && (
              <div className="gamification-meter">
                <label htmlFor="next-milestone">Pròxima fita</label>
                <span aria-hidden="true">{data.completedDays} de {next}</span>
                <progress id="next-milestone" value={data.completedDays} max={next} aria-valuetext={`${data.completedDays} de ${plural(next, "dia", "dies")}`} />
              </div>
            )}
            <ul className="gamification-list" role="list">
              {MILESTONES.map((days) => (
                <li key={days} data-testid={`progress-milestone-${days}`}>
                  <strong>{plural(days, "dia registrat", "dies registrats")}</strong>
                  {data.completedDays >= days
                    ? <span className="gamification-earned"><CheckCircle2 size={16} aria-hidden="true" />Assolida</span>
                    : <span>Pendent</span>}
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}
    </>
  );
}

export default function Progress({ today, onJournal }: { today: string; onJournal: () => void }) {
  const { data, reload } = useLoad(() => api<Overview>("/games/overview"));
  const day = data?.day ?? today;
  const featured = data?.daily ?? dailyGame(day);
  const completed = data?.records.some(row => row.game === featured && row.today !== null);
  const [scores, setScores] = useState<Selection | null>(null);
  const [revision, setRevision] = useState(0);
  const [playing, setPlaying] = useState<Selection | null>(null);

  useEffect(() => {
    const refresh = () => { if (!document.hidden) void reload(); };
    document.addEventListener("visibilitychange", refresh);
    const timer = window.setInterval(refresh, 60_000);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.clearInterval(timer);
    };
  }, [reload]);

  useBack(() => setScores(null), Boolean(scores));

  function play(game: Game) {
    setPlaying({ game, mode: "Clàssic" });
  }

  return (
    <div className="screen gamification" data-testid="gamification">
      <header className="screen-head">
        <h1>Progrés</h1>
        <time dateTime={day} className="arcade-date"><CalendarDays size={16} />{formatShortDate(day)}</time>
      </header>
      <div className="arcade-switch" role="group" aria-label="Seccions de progrés">
        <button aria-pressed={!scores} onClick={() => setScores(null)}><Gamepad2 size={20} /> Jocs</button>
        <button aria-pressed={Boolean(scores)} onClick={() => setScores(scores ?? {game: featured, mode: "Clàssic"})}>
          <Trophy size={18} /> Puntuacions
        </button>
      </div>
      {scores ? (
        <Scores key={day + revision} selected={scores} featured={featured} select={setScores} play={setPlaying} />
      ) : (
        <>
          {data && (
            <p className="arcade-attempts" role="status" data-testid="attempts">
              <strong>{attemptsText(data.attempts.remaining)}</strong>
              {data.attempts.journal ? "Registre d’avui fet: inclou l’intent extra. Els altres jocs són lliures."
                : <button type="button" onClick={onJournal}>Omple el registre i guanya’n un d’extra</button>}
            </p>
          )}
          <button className="daily-game" data-testid="play-daily" onClick={() => play(featured)}>
            <Cover game={featured} />
            <span className="daily-label">
              {completed ? <CheckCircle2 size={16} /> : <CalendarDays size={16} />}
              {completed ? "Joc diari completat" : "Joc diari"}
            </span>
            <span className="daily-bottom">
              <strong>{games[featured].name}</strong>
              <span className="daily-cta"><Play size={16} fill="currentColor" /> Juga</span>
            </span>
          </button>
          <section aria-label="Galeria de jocs">
            <h2 className="arcade-section">Tots els jocs</h2>
            <div className="game-gallery">
              {gameIds.map(id => (
                <button key={id} onClick={() => play(id)} data-testid={`play-${id}`}>
                  <Cover game={id} />
                  <span><strong>{games[id].name}</strong><small>{games[id].subtitle}</small></span>
                  <span className="gallery-play"><Play size={16} fill="currentColor" /></span>
                </button>
              ))}
            </div>
          </section>
          <JournalProgress today={day} />
        </>
      )}
      {playing && <GameRoom selection={playing} overview={data} isDaily={playing.game === featured}
        onClose={() => setPlaying(null)} onAttempt={() => void reload()} onJournal={onJournal} onSaved={() => {
          setRevision(previous => previous + 1);
          void reload();
        }} onScores={selection => {
          setPlaying(null);
          setScores(selection);
          window.scrollTo(0, 0);
        }} />}
    </div>
  );
}

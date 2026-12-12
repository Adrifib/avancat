import { Check, Medal, RefreshCw, Trophy } from "lucide-react";
import { useState } from "react";
import { api, errorMessage, write } from "../../api";
import { formatShortDate } from "../../format";
import { Button, Card, ErrorState, Loading } from "../../ui";
import { useLoad } from "../../ui/useLoad";
import { gameIds, games, scoreText, type Game, type Selection } from "./games";
import type { Mode } from "./pong";

type Board = {
  best: number | null;
  nickname: string | null;
  leaders: { nickname: string; score: number; place: number; mine: number }[];
  recent: { score: number; day: string }[];
};

export function getBoard({ game, mode }: Selection, daily: boolean) {
  const params = new URLSearchParams({ game, mode, daily: String(daily) });
  return api<Board>("/games/board?" + params);
}

type Props = {
  selected: Selection;
  select: (value: Selection) => void;
  play: (selection: Selection) => void;
};

export default function Scores({ selected, select, play }: Props) {
  const { game, mode } = selected;
  const [daily, setDaily] = useState(true);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  const { data, error, loading, reload } = useLoad(() => getBoard(selected, daily), [game, mode, daily]);
  const best = data?.best;

  async function participate() {
    setSaving(true);
    setFailure("");
    try {
      await write("/games/participation", { enabled: !data?.nickname });
      await reload();
    } catch (reason) {
      setFailure(errorMessage(reason));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="game-scores stack">
      <div className="game-filters">
        <select aria-label="Joc" value={game} disabled={saving} onChange={event => select({
          game: event.target.value as Game, mode: "Clàssic",
        })}>
          {gameIds.map(id => <option key={id} value={id}>{games[id].name}</option>)}
        </select>
        {game !== "music" && (
          <select aria-label="Modalitat" value={mode} disabled={saving} onChange={event => select({
            game, mode: event.target.value as Mode,
          })}>
            <option>Clàssic</option><option>Tranquil</option>
          </select>
        )}
      </div>
      <Card className="score-board">
        <div className="score-head">
          <h2><Trophy size={21} /> Rànquing</h2>
          <button type="button" aria-label="Actualitza el rànquing" onClick={reload}><RefreshCw size={18} /></button>
        </div>
        <div className="arcade-switch" role="group" aria-label="Període">
          <button aria-pressed={daily} disabled={saving} onClick={() => setDaily(true)}>Avui</button>
          <button aria-pressed={!daily} disabled={saving} onClick={() => setDaily(false)}>Històric</button>
        </div>
        {loading ? <Loading /> : error ? <ErrorState message={error} onRetry={reload} /> : data && (
          <>
            <div className="personal-score">
              <span>La teva millor marca</span>
              <strong>{best == null ? "—" : scoreText(game, best)}</strong>
            </div>
            {data.leaders.length === 0
              ? <p className="arcade-hint">Encara no hi ha marques compartides per a aquest període.</p>
              : <ol className="rank-list">
                  {data.leaders.map(row => (
                    <li key={row.nickname} className={row.mine ? "my-score" : ""}>
                      <span className="rank-place">{row.place}</span>
                      <span>{row.mine ? "Tu" : row.nickname}</span>
                      <strong>{scoreText(game, row.score)}</strong>
                    </li>
                  ))}
                </ol>}
            <div className="rank-privacy">
              <p>{data.nickname
                ? <>Hi participes com a <strong>{data.nickname}</strong>.</>
                : "Pots compartir les teves millors marques de tots els jocs amb un pseudònim automàtic."}</p>
              <Button variant="secondary" disabled={saving} onClick={participate}>
                {data.nickname ? "Surt del rànquing" : "Participa en el rànquing"}
              </Button>
              {failure && <p role="alert">{failure}</p>}
            </div>
          </>
        )}
      </Card>
      {data && !error && !loading && (
        <Card title="Últimes partides" className="score-history">
          {data.recent.length === 0 && <p className="arcade-hint">Cap partida en aquest període.</p>}
          {data.recent.map((entry, index) => (
            <div key={index}>
              {entry.score === best ? <Medal size={17} /> : <Check size={17} />}
              <span>{formatShortDate(entry.day)}</span>
              <strong>{scoreText(game, entry.score)}</strong>
            </div>
          ))}
          <Button className="btn-block" onClick={() => play(selected)}>Juga a {games[game].name}</Button>
        </Card>
      )}
    </div>
  );
}

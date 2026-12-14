import { ArrowLeft, RotateCcw, Trophy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { errorMessage, write } from "../../api";
import { Button, ErrorState } from "../../ui";
import { useBack } from "../../ui/useBack";
import AttemptGate from "./AttemptGate";
import Cover from "./Cover";
import { games, recordFor, scoreText, type Overview, type Result, type Selection } from "./games";
import MusicGame from "./MusicGame";
import PingPong from "./PingPong";
import type { Mode } from "./pong";
import Runner from "./Runner";
import Tap from "./Tap";
import TenSeconds from "./TenSeconds";
import { getBoard } from "./Scores";

const components = { music: MusicGame, pong: PingPong, runner: Runner, timer: TenSeconds, tap: Tap };
type Props = {
  selection: Selection;
  overview: Overview | null;
  isDaily: boolean;
  onClose: () => void;
  onSaved: () => void;
  onScores: (selection: Selection) => void;
  onAttempt: () => void;
  onJournal: () => void;
};

export default function GameRoom({ selection, overview, isDaily, onClose, onSaved, onScores, onAttempt, onJournal }: Props) {
  const { game } = selection;
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState(selection.mode);
  const [result, setResult] = useState<Result | null>(null);
  const [saved, setSaved] = useState<Overview | null>(null);
  const [place, setPlace] = useState<number>();
  const [failure, setFailure] = useState("");
  const [attempt, setAttempt] = useState<string | null>(null);
  const [left, setLeft] = useState<Overview["attempts"] | null>(null);
  const GameComponent = components[game];
  useBack(onClose);

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  useEffect(() => {
    dialog.current!.scrollTop = 0;
    const heading = dialog.current!.querySelector<HTMLElement>("h2");
    if (heading) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
  }, [result, attempt]);

  async function save(round: Result) {
    setFailure("");
    const { game, mode, score, attempt } = round;
    try {
      const updated = await write<Overview>("/games/scores", { game, mode, score, attempt });
      setSaved(updated);
      onSaved();
    } catch (reason) {
      setFailure(errorMessage(reason));
    }
  }

  useEffect(() => {
    if (!result || !saved || !isDaily) return;
    let active = true;
    void getBoard(result, true).then(board => {
      if (active) setPlace(board.leaders.find(row => row.mine)?.place);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [result, saved, isDaily]);

  function finish(score: number, mode: Mode, detail: string, elapsedMs?: number) {
    if (!attempt) return;
    const round = { game, mode, score, detail, attempt, elapsedMs };
    setMode(mode);
    setResult(round);
    void save(round);
  }

  const records = saved ?? overview;
  const personal = recordFor(records, game, mode);
  return (
    <dialog ref={dialog} className="game-room" aria-label={games[game].name}
      onCancel={event => { event.preventDefault(); onClose(); }}>
      <div className="room-layout">
        <header className="room-bar">
          <button type="button" onClick={onClose}><ArrowLeft size={20} /> Torna</button>
          <span>{isDaily ? "Joc diari" : "Joc lliure"}</span>
        </header>
        <div className="room-content">
          {result ? (
            <section className="card game-result" data-testid="game-result">
              <div className="game-result-art"><Cover game={game} elapsedMs={result.elapsedMs} /></div>
              <div className="game-result-medal"><Trophy size={30} /></div>
              <h2 tabIndex={-1}>{games[game].name}</h2>
              {game !== "music" && <span>{mode}</span>}
              <strong className="game-total">{scoreText(game, result.score)}</strong>
              <p>{result.detail}</p>
              {failure ? <ErrorState message={failure} onRetry={() => save(result)} />
                : !saved ? <p role="status">Desant el resultat…</p>
                : <div className="game-records" role="status">
                    <div><span>Avui</span><strong>{scoreText(game, personal?.today ?? result.score)}</strong></div>
                    <div><span>Rècord</span><strong>{scoreText(game, personal?.best ?? result.score)}</strong></div>
                    {place && <div><span>Posició avui</span><strong>#{place}</strong></div>}
                  </div>}
              <div className="result-actions">
                <Button disabled={!saved && !failure} onClick={() => {
                  setSaved(null);
                  setPlace(undefined);
                  setFailure("");
                  setResult(null);
                  setLeft(saved?.attempts ?? left);
                  setAttempt(null);
                }}><RotateCcw size={19} /> Nova partida</Button>
                <Button variant="secondary" disabled={!saved && !failure}
                  onClick={() => onScores({ game, mode })}>Veure el rànquing</Button>
              </div>
            </section>
          ) : !attempt ? (
            <AttemptGate game={game} isDaily={isDaily} attempts={left ?? overview?.attempts ?? null} onRefused={() => { setLeft(null); onAttempt(); }}
              onJournal={onJournal} onStarted={(id, attempts) => {
                setAttempt(id);
                setLeft(attempts);
                onAttempt();
              }} />
          ) : (
            <GameComponent finish={finish} initialMode={mode} best={{
              Clàssic: recordFor(records, game, "Clàssic")?.best ?? 0,
              Tranquil: recordFor(records, game, "Tranquil")?.best ?? 0,
            }} />
          )}
        </div>
      </div>
    </dialog>
  );
}

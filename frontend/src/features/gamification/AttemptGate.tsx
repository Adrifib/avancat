import { Play } from "lucide-react";
import { useState } from "react";
import { errorMessage, write } from "../../api";
import { Button, Card, Loading } from "../../ui";
import Cover from "./Cover";
import { attemptsText, games, type Attempts, type Game } from "./games";

type Props = {
  game: Game;
  /** Only today's game spends attempts; the rest can be played as often as wanted. */
  isDaily: boolean;
  attempts: Attempts | null;
  onStarted: (attempt: string, attempts: Attempts) => void;
  onRefused: () => void;
  onJournal: () => void;
};

/** Today's game spends an attempt here, before the game appears, so quitting halfway does not give it back. */
export default function AttemptGate({ game, isDaily, attempts, onStarted, onRefused, onJournal }: Props) {
  const [starting, setStarting] = useState(false);
  const [failure, setFailure] = useState("");

  async function start() {
    setStarting(true);
    setFailure("");
    try {
      const started = await write<{ attempt: string; attempts: Attempts }>("/games/attempts", { game }, "POST");
      onStarted(started.attempt, started.attempts);
    } catch (reason) {
      setFailure(errorMessage(reason));
      setStarting(false);
      onRefused();
    }
  }

  return (
    <Card className="attempt-gate" testId="attempt-gate">
      <Cover game={game} />
      <h2 tabIndex={-1}>{games[game].name}</h2>
      {!isDaily ? (
        <>
          <p>Joc lliure: hi pots jugar tantes vegades com vulguis.</p>
          <p className="arcade-hint">La marca entra al rànquing històric amb un pseudònim automàtic, sense el teu nom.</p>
          <Button className="btn-block" disabled={starting} onClick={start} data-testid="attempt-start">
            <Play /> Juga
          </Button>
        </>
      ) : !attempts ? <Loading /> : attempts.remaining > 0 ? (
        <>
          <p><strong>{attemptsText(attempts.remaining)}</strong></p>
          <p>En començar en gastes un, encara que surtis abans d’acabar.</p>
          <p className="arcade-hint">La marca entra al rànquing amb un pseudònim automàtic, sense el teu nom.</p>
          <Button className="btn-block" disabled={starting} onClick={start} data-testid="attempt-start">
            <Play /> Gasta un intent i juga
          </Button>
        </>
      ) : (
        <p data-testid="attempt-none">
          {attempts.journal ? "Ja has fet les partides del joc diari. Demà en tindràs més."
            : "Has gastat l’intent del joc diari."} Els altres jocs són lliures.
        </p>
      )}
      {isDaily && attempts && !attempts.journal && (
        <>
          <p>Omple el registre de símptomes d’avui i tindràs un intent extra.</p>
          <Button variant="secondary" className="btn-block" onClick={onJournal}>Omple el registre</Button>
        </>
      )}
      {failure && <p role="alert">{failure}</p>}
    </Card>
  );
}

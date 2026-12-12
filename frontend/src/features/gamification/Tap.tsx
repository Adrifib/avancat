import { Hand, Trophy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { GameProps } from "./games";
import "./Tap.css";

const length = { Clàssic: 10, Tranquil: 5 };

export default function Tap({ best, initialMode, finish }: GameProps) {
  const [mode, setMode] = useState(initialMode);
  const [running, setRunning] = useState(false);
  const [left, setLeft] = useState(length[initialMode]);
  const [count, setCount] = useState(0);
  const taps = useRef(0);
  const next = useRef<0 | 1 | null>(null);
  const [side, setSide] = useState<0 | 1 | null>(null);
  const done = useRef(finish);
  done.current = finish;

  useEffect(() => {
    if (!running) return;
    const end = performance.now() + length[mode] * 1000;
    const timer = window.setInterval(() => {
      const remaining = end - performance.now();
      setLeft(Math.max(0, Math.ceil(remaining / 1000)));
      if (remaining > 0) return;
      window.clearInterval(timer);
      const total = taps.current;
      done.current(total, mode, total + " tocs en " + length[mode] + " segons");
    }, 100);
    return () => window.clearInterval(timer);
  }, [running, mode]);

  // Només compta si s'alterna; el primer toc posa en marxa el temps.
  function press(button: 0 | 1) {
    if (next.current !== null && button !== next.current) return;
    next.current = button === 0 ? 1 : 0;
    setSide(next.current);
    taps.current += 1;
    setCount(taps.current);
    setRunning(true);
  }

  return (
    <section className="card tap-game" data-testid="tap">
      <header>
        <h2><Hand size={22} /> Toc-toc</h2>
        <span><Trophy size={16} /> {best[mode]} pts</span>
      </header>
      <p role="status">{running ? `Queden ${left} s · ${count} tocs` :
        `Toca els dos botons, un i després l’altre, tan de pressa com puguis durant ${length[mode]} segons. Si et canses, para.`}</p>
      <div className="tap-options" role="group" aria-label="Durada">
        {(["Tranquil", "Clàssic"] as const).map(option => (
          <button type="button" key={option} disabled={running} aria-pressed={option === mode}
            onClick={() => { setMode(option); setLeft(length[option]); }}>
            {option}<small>{length[option]} s</small>
          </button>
        ))}
      </div>
      <div className="tap-pads">
        {([0, 1] as const).map(button => (
          <button type="button" key={button} data-next={side === button}
            aria-label={button === 0 ? "Botó esquerre" : "Botó dret"}
            onPointerDown={event => { if (event.button === 0) press(button); }}
            onClick={event => { if (!event.detail) press(button); }}>
            {button === 0 ? "1" : "2"}
          </button>
        ))}
      </div>
    </section>
  );
}

import { Play, Square, Timer, Trophy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { GameProps } from "./games";
import { paintStage } from "./timerArt";
import "./TenSeconds.css";

const reveal = { Clàssic: 3, Tranquil: 5 };
const target = 10_000;
const seconds = (ms: number) => (ms / 1000).toFixed(3).replace(".", ",") + " s";

export default function TenSeconds({ best, initialMode, finish }: GameProps) {
  const [mode, setMode] = useState(initialMode);
  const [phase, setPhase] = useState<"ready" | "visible" | "hidden">("ready");
  const started = useRef<number | null>(null);
  const face = useRef<HTMLCanvasElement>(null);
  const running = phase !== "ready";

  useEffect(() => {
    const ctx = face.current!.getContext("2d")!;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const start = started.current;
    if (start === null) {
      paintStage(ctx, 0, 300);
      return;
    }
    let frame: number;
    function tick() {
      const elapsed = performance.now() - start!;
      if (elapsed >= reveal[mode] * 1000) {
        paintStage(ctx, 0, 300, 1);
        setPhase("hidden");
        return;
      }
      const remaining = reveal[mode] * 1000 - elapsed;
      const curtain = reduced ? 0 : Math.max(0, 1 - remaining / 180) ** 2;
      paintStage(ctx, elapsed, 300, curtain);
      frame = requestAnimationFrame(tick);
    }
    tick();
    return () => cancelAnimationFrame(frame);
  }, [running, mode]);

  function press() {
    const now = performance.now();
    if (started.current === null) {
      started.current = now;
      setPhase("visible");
      return;
    }
    const elapsed = Math.round(now - started.current);
    const delta = elapsed - target;
    const deviation = Math.abs(delta);
    const verdict = delta === 0 ? "Temps exacte!" :
      seconds(deviation) + (delta < 0 ? " abans" : " després");
    finish(Math.max(0, target - deviation), mode, seconds(elapsed) + " · " + verdict, elapsed);
  }

  return (
    <section className="card ten-seconds" data-testid="timer">
      <header>
        <h2><Timer size={22} /> Deu segons</h2>
        <span><Trophy size={16} /> {best[mode]} pts</span>
      </header>
      <canvas width={720} height={600} ref={face} aria-hidden="true" />
      <div className="timer-controls">
        <p role="status">{phase === "ready" ? "Atura la brasa als 10 segons. Quan es tanqui el teló, continua comptant." :
          phase === "visible" ? "Segueix la brasa fins que es tanqui el teló." : "Atura’l quan creguis que han passat 10 segons en total."}</p>
        <div className="timer-options" role="group" aria-label="Temps visible">
          {(["Tranquil", "Clàssic"] as const).map(option => (
            <button type="button" key={option} disabled={running} aria-pressed={option === mode}
              onClick={() => setMode(option)}>
              {option}<small>{reveal[option]} s visibles</small>
            </button>
          ))}
        </div>
        <button type="button" className="timer-action" data-running={running}
          onPointerDown={event => {
            if (event.isPrimary && event.button === 0) press();
          }}
          onKeyDown={event => {
            if (event.key === " " || event.key === "Enter") {
              event.preventDefault();
              if (!event.repeat) press();
            }
          }}
          onClick={event => { if (!event.detail) press(); }}>
          {running ? <><Square fill="currentColor" size={18} /> Atura</> :
            <><Play fill="currentColor" size={18} /> Comença</>}
        </button>
      </div>
    </section>
  );
}

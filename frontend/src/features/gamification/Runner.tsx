import { ArrowUp, MountainSnow, Pause, Play, Trophy } from "lucide-react";
import type { GameProps } from "./games";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../ui";
import { advance, newTrail, type Pace } from "./trail";
import { paintTrail } from "./trailArt";
import "./Runner.css";

type Phase = "ready" | "running" | "paused";

export default function Runner({ best, initialMode, finish }: GameProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const trail = useRef(newTrail());
  const [phase, setPhase] = useState<Phase>("ready");
  const [pace, setPace] = useState<Pace>(initialMode);
  const [meters, setMeters] = useState(0);
  const [stars, setStars] = useState(0);
  const [shield, setShield] = useState(false);
  const running = phase === "running";
  const paused = phase === "paused";
  const milestone = Math.floor(meters / 100) * 100;

  function action() {
    if (running) {
      trail.current.queued = .11;
      return;
    }
    if (!paused) {
      trail.current = newTrail();
      setMeters(0);
      setStars(0);
      setShield(false);
    }
    setPhase("running");
  }

  useEffect(() => {
    const ctx = canvas.current!.getContext("2d")!;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const game = trail.current;
    paintTrail(ctx, game, reduced);
    if (!running) return;

    let previous = performance.now();
    let frame: number;
    let remaining = 0;
    let collected = 0;
    let protectedFox = false;
    let displayed = Math.floor(game.distance / 10);
    const step = 1 / 120;
    function tick(now: number) {
      remaining += Math.min(.08, Math.max(0, now - previous) / 1000);
      previous = now;
      let alive = true;
      while (remaining >= step && alive) {
        alive = advance(game, step, pace);
        remaining -= step;
      }
      paintTrail(ctx, game, reduced);
      if (collected !== game.stars || protectedFox !== game.shield) {
        collected = game.stars;
        protectedFox = game.shield;
        setStars(collected);
        setShield(protectedFox);
      }
      const score = Math.floor(game.distance / 10);
      if (score !== displayed) {
        displayed = score;
        setMeters(score);
      }
      if (!alive) {
        finish(score, pace, `${game.stars} estrelles · ${game.saves} cops evitats`);
        return;
      }
      frame = requestAnimationFrame(tick);
    }
    function pause() {
      cancelAnimationFrame(frame);
      setPhase("paused");
    }
    function keydown(event: KeyboardEvent) {
      if (event.code === "Escape") {
        event.preventDefault();
        pause();
      }
      if (event.code !== "Space" && event.code !== "ArrowUp") return;
      if (event.target instanceof HTMLElement && !event.target.closest(".runner") &&
          event.target.closest("button, input, textarea, select, a")) return;
      if (event.target instanceof HTMLElement && event.target.closest(".runner-pause")) return;
      event.preventDefault();
      if (!event.repeat) game.queued = .11;
    }
    frame = requestAnimationFrame(tick);
    window.addEventListener("keydown", keydown);
    window.addEventListener("blur", pause);
    document.addEventListener("visibilitychange", pause);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", keydown);
      window.removeEventListener("blur", pause);
      document.removeEventListener("visibilitychange", pause);
    };
  }, [running, pace]);

  return (
    <section className="card runner" data-testid="runner" aria-label="Camí del bosc">
      <div className="runner-head">
        <h2><MountainSnow aria-hidden="true" /> Camí del bosc</h2>
        <span><Trophy size={16} aria-hidden="true" /> Rècord {best[pace]} m</span>
      </div>
      <div className="runner-stage">
        <canvas width={360} height={216} ref={canvas} aria-hidden="true"
          onPointerDown={event => {
            if (running && event.isPrimary && event.button === 0) action();
          }} />
        <strong className="runner-score" ><span data-testid="distance">{meters} m</span> · ★ {stars}{shield && " · Escut"}</strong>
        {running && <button className="runner-pause" type="button" aria-label="Posa en pausa"
          onClick={() => setPhase("paused")}><Pause size={19} fill="currentColor" /></button>}
        <div role="status" className="runner-message">
          {paused && "En pausa"}
        </div>
      </div>
      <p>Toca o prem espai per saltar. Cada 3 estrelles guanyes un escut contra una topada.</p>
      {running || paused ? (
        <div className="runner-goal">
          <span>{milestone} m</span>
          <progress aria-label="Progrés fins a la pròxima fita" max={100} value={meters - milestone} />
          <span>{milestone + 100} m</span>
        </div>
      ) : (
        <div className="runner-modes" role="group" aria-label="Ritme">
          {(["Tranquil", "Clàssic"] as const).map(mode => (
            <button type="button" key={mode} aria-pressed={pace === mode}
              onClick={() => {
                if (pace === mode) return;
                setPace(mode);
                setMeters(0);
                setPhase("ready");
                trail.current = newTrail();
              }}>{mode}</button>
          ))}
        </div>
      )}
      <Button className="btn-block" onClick={action}>
        {running ? <ArrowUp /> : <Play />}
        {running ? "Salta" : paused ? "Continua" : "Comença la cursa"}
      </Button>
    </section>
  );
}

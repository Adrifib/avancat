import { ArrowLeft, ArrowRight, AudioLines, Pause, Play, Volume2, VolumeX } from "lucide-react";
import type { GameProps } from "./games";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../../ui";
import { hitBeat, judge, modes, newMatch, sideAt, tempo, timeline, type Mode, type Side } from "./pong";
import { makeCourt, paintPong } from "./pongCourt";
import { PongMusic } from "./pongMusic";
import "./PingPong.css";

type Phase = "ready" | "running" | "paused";

export default function PingPong({ initialMode, finish }: GameProps) {
  const panel = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const music = useRef<PongMusic | null>(null);
  const origin = useRef(0);
  const match = useRef(newMatch());
  const [result, setResult] = useState(match.current);
  const [phase, setPhase] = useState<Phase>("ready");
  const [mode, setMode] = useState<Mode>(initialMode);
  const [sound, setSound] = useState(Boolean(window.AudioContext));
  const [cue, setCue] = useState("");
  const [feedback, setFeedback] = useState("");
  const running = phase === "running";
  const paused = phase === "paused";
  const clock = useMemo(() => timeline(mode), [mode]);

  function stopMusic() {
    music.current?.stop();
    music.current = null;
  }

  function startMusic() {
    try {
      const track = new PongMusic();
      music.current = track;
      void track.resume().catch(() => {
        if (music.current === track) {
          stopMusic();
          setSound(false);
        }
      });
    } catch {
      setSound(false);
    }
  }

  function start() {
    match.current = paused
      ? { ...match.current, feedback: "", returned: false, feedbackBeat: -10 }
      : newMatch();
    setResult(match.current);
    // Leave two lead-in beats before the next unplayed ball on resume.
    const lead = paused ? hitBeat(match.current.played) - 2 : 0;
    origin.current = performance.now() + 160 - clock.timeAt(lead) * 1000;
    if (sound) startMusic();
    setCue("Prepara’t");
    setFeedback("");
    setPhase("running");
    panel.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }

  function pause() {
    stopMusic();
    setPhase("paused");
  }

  function strike(side: Side) {
    if (!running) return;
    const beat = clock.beatAt((performance.now() - origin.current) / 1000);
    const before = match.current;
    const after = judge(before, beat, mode, side);
    if (after === before) return;
    if (after.played > before.played) music.current?.hit(after.perfect > before.perfect);
    match.current = after;
    setResult(after);
  }

  useEffect(() => {
    if (paused) return;
    const ctx = canvas.current!.getContext("2d")!;
    const court = makeCourt();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!running) {
      paintPong(ctx, court, 3.65, newMatch(), reduced);
      return;
    }

    let frame: number;
    let lastCue = "Prepara’t";
    let lastFeedback = "";
    function tick() {
      const beat = clock.beatAt((performance.now() - origin.current) / 1000);
      const current = judge(match.current, beat, mode);
      if (current.miss) {
        stopMusic();
        finish(current.points, mode, `${current.miss} · ${current.played} cops · ${current.perfect} perfectes`);
        return;
      }
      music.current?.schedule(beat, clock.timeAt);
      if (current !== match.current) {
        match.current = current;
        setResult(current);
      }
      const remaining = hitBeat(current.played) - beat;
      const side = sideAt(current.played);
      const message = beat - current.feedbackBeat < 1 ? current.feedback : "";
      if (message !== lastFeedback) {
        lastFeedback = message;
        setFeedback(message);
      }
      let nextCue = "";
      if (beat < 3) nextCue = beat < 0 ? "Prepara’t" : String(3 - Math.floor(beat));
      else if (side && remaining < 1.35) nextCue = side;
      if (nextCue !== lastCue) {
        lastCue = nextCue;
        setCue(nextCue);
      }
      paintPong(ctx, court, beat, current, reduced);
      frame = requestAnimationFrame(tick);
    }
    function keydown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        pause();
      }
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      if (!event.repeat) strike(event.key === "ArrowLeft" ? "left" : "right");
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) pause();
    });
    observer.observe(canvas.current!);
    frame = requestAnimationFrame(tick);
    window.addEventListener("keydown", keydown);
    window.addEventListener("blur", pause);
    document.addEventListener("visibilitychange", pause);
    return () => {
      cancelAnimationFrame(frame);
      stopMusic();
      observer.disconnect();
      window.removeEventListener("keydown", keydown);
      window.removeEventListener("blur", pause);
      document.removeEventListener("visibilitychange", pause);
    };
  }, [running, paused, mode, clock]);

  return (
    <section className="card pong" data-testid="pong" ref={panel} aria-label="Ping-pong al ritme">
      <header>
        <h2><AudioLines aria-hidden="true" /> Ping-pong al ritme</h2>
        <button type="button" className="pong-icon" aria-label="Música" aria-pressed={sound}
          disabled={!window.AudioContext} onClick={() => {
            setSound(!sound);
            if (sound) stopMusic();
            else if (running) startMusic();
          }}>
          {sound ? <Volume2 /> : <VolumeX />}
        </button>
      </header>
      <div className="pong-court">
        <canvas width={720} height={472} ref={canvas} aria-hidden="true" />
        {running && (
          <>
            <span className="pong-score">{result.points} pts · {tempo(mode, result.played)} BPM</span>
            {feedback && <span className="pong-hit" role="status">{feedback}</span>}
            <button type="button" className="pong-icon" aria-label="Pausa la partida" onClick={pause}>
              <Pause size={18} fill="currentColor" />
            </button>
          </>
        )}
        {paused && <strong className="pong-caption">En pausa</strong>}
      </div>
      {(running || paused) ? (
        <div className="pong-play">
          <div className="pong-feedback" role="status">
            <strong>{paused ? "En pausa" : cue === "left" ? "← Esquerra" : cue === "right" ? "Dreta →" : cue || "Al ritme!"}</strong>
            <span>Ratxa ×{result.played}</span>
          </div>
          {paused ? (
            <div className="pong-pair">
              <Button variant="secondary" onClick={() => {
                const { points, played, perfect } = match.current;
                finish(points, mode, `Partida acabada · ${played} cops · ${perfect} perfectes`);
              }}>Acaba</Button>
              <Button onClick={start}>Continua</Button>
            </div>
          ) : (
            <div className="pong-pair">
              {(["left", "right"] as const).map(side => (
                <button key={side} type="button" className="pong-pad" data-active={cue === side}
                  onPointerDown={event => {
                    if (event.isPrimary && event.button === 0) strike(side);
                  }}
                  onClick={event => { if (event.detail === 0) strike(side); }}>
                  {side === "left" ? <><ArrowLeft /> Esquerra</> : <>Dreta <ArrowRight /></>}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="pong-menu">
          <p>Toca el costat de la pilota quan arribi al cercle. El ritme s’accelera amb cada cop. Si falles, s’acaba!</p>
          <div className="pong-pair" role="group" aria-label="Tempo">
            {(["Tranquil", "Clàssic"] as const).map(speed => (
              <button type="button" key={speed} aria-pressed={speed === mode}
                onClick={() => {
                  if (speed !== mode) setPhase("ready");
                  setMode(speed);
                }}>
                {speed}<small>{modes[speed].bpm} BPM</small>
              </button>
            ))}
          </div>
          <Button className="btn-block" onClick={start}>
            <Play /> Comença el partit
          </Button>
        </div>
      )}
    </section>
  );
}

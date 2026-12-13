import { Music2, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button, Card } from "../../ui";
import type { GameProps } from "./games";
import "./MusicGame.css";

const notes = ["Do", "Re", "Mi", "Fa", "Sol", "La", "Si", "Do agut"];
const frequencies = [261.63, 293.66, 329.63, 349.23, 392, 440, 493.88, 523.25];
/** La partida s'acaba en superar la cinquena ronda: és un joc curt i diari. */
export const MUSIC_ROUNDS = 5;
const randomNote = () => Math.floor(Math.random() * notes.length);
type Phase = "ready" | "listen" | "repeat";

function playTone(context: AudioContext | null, index: number) {
  if (!context || context.state === "closed") return;
  const now = context.currentTime;
  // Piano strings ring together, with brighter partials fading first.
  const partials = [1, .65, .34, .17, .08, .045, .025, .014];
  partials.forEach((weight, i) => {
    const harmonic = i + 1;
    const hz = frequencies[index] * harmonic * Math.sqrt(1 + .00021 * i * i);
    const decay = 1.65 / (1 + i * .58);
    const tone = context.createOscillator();
    const volume = context.createGain();
    tone.frequency.value = hz;
    volume.gain.setValueAtTime(0, now);
    volume.gain.linearRampToValueAtTime(.14 * weight, now + .004);
    volume.gain.exponentialRampToValueAtTime(.05 * weight, now + .09);
    volume.gain.exponentialRampToValueAtTime(.00005, now + decay);
    tone.connect(volume).connect(context.destination);
    tone.start(now);
    tone.stop(now + decay);
  });
}

export default function MusicGame({ best, finish }: GameProps) {
  const audio = useRef<AudioContext | null>(null);
  const [sound, setSound] = useState(Boolean(window.AudioContext));
  const [phase, setPhase] = useState<Phase>("ready");
  const [sequence, setSequence] = useState<number[]>([]);
  const [position, setPosition] = useState(0);
  const [lit, setLit] = useState<number | null>(null);
  const score = Math.max(0, sequence.length - 1);

  function enableAudio() {
    try {
      audio.current ??= new AudioContext();
      void audio.current.resume().catch(() => setSound(false));
    } catch {
      setSound(false);
    }
  }

  useEffect(() => () => { void audio.current?.close(); }, []);

  useEffect(() => {
    if (phase !== "listen") return;
    const timers: number[] = [];
    sequence.forEach((note, index) => {
      const start = 650 + index * 720;
      timers.push(window.setTimeout(() => {
        setLit(note);
        if (sound) playTone(audio.current, note);
      }, start));
      timers.push(window.setTimeout(() => setLit(null), start + 460));
    });
    timers.push(window.setTimeout(() => {
      setPosition(0);
      setPhase("repeat");
    }, 650 + sequence.length * 720));
    return () => timers.forEach(window.clearTimeout);
  }, [phase, sequence, sound]);

  useEffect(() => {
    if (phase === "ready" || position === 0) return;
    const timer = window.setTimeout(() => setLit(null), 200);
    return () => window.clearTimeout(timer);
  }, [position, phase]);

  function listen(pattern: number[]) {
    if (sound) enableAudio();
    setSequence(pattern);
    setLit(null);
    setPosition(0);
    setPhase("listen");
  }

  function press(note: number) {
    if (phase !== "repeat") return;
    if (sound) playTone(audio.current, note);
    setLit(note);
    if (note !== sequence[position]) {
      finish(score, "Clàssic", `Tocava ${notes[sequence[position]]}.`);
      return;
    }
    setPosition(position + 1);
    if (position + 1 === sequence.length) {
      if (sequence.length >= MUSIC_ROUNDS) {
        finish(sequence.length, "Clàssic", `Has superat les ${MUSIC_ROUNDS} rondes!`);
        return;
      }
      setSequence([...sequence, randomNote()]);
      setPhase("listen");
    }
  }

  return (
    <Card className="music-game" testId="music-game">
      <div className="music-heading">
        <h2><Music2 aria-hidden="true" size={22} /> Memòria musical</h2>
        <button type="button" aria-label="So" aria-pressed={sound}
          disabled={!window.AudioContext}
          onClick={() => {
            setSound(!sound);
            if (!sound) enableAudio();
            else void audio.current?.suspend();
            if (phase === "listen") setLit(null);
          }}>
          {sound ? <Volume2 /> : <VolumeX />}
        </button>
      </div>
      <div className="music-score">
        <span>Punts <strong>{score}</strong></span>
        <span>Millor marca <strong>{Math.max(best.Clàssic, score)}</strong></span>
      </div>
      <p role="status" aria-atomic="true">
        {phase === "ready" && `Repeteix les notes en ordre. A cada ronda se n’afegeix una, fins a ${MUSIC_ROUNDS} rondes.`}
        {phase === "listen" && `Ronda ${sequence.length} de ${MUSIC_ROUNDS} · Mira i escolta ${lit === null ? "" : notes[lit]}`}
        {phase === "repeat" && `Et toca! · ${position} de ${sequence.length}`}
      </p>
      <div className="music-keys">
        {notes.map((name, index) => (
          <button type="button" key={name} aria-label={name}
            aria-disabled={phase !== "repeat"} data-lit={lit === index}
            onClick={() => press(index)}>
            <small>{index + 1}</small><Music2 size={20} aria-hidden="true" />{index === 7 ? "Do′" : name}
          </button>
        ))}
      </div>
      {phase === "ready"
        ? <Button onClick={() => listen([randomNote()])}>Comença a jugar</Button>
        : <Button variant="secondary" disabled={phase === "listen"} onClick={() => listen(sequence)}>Repeteix la seqüència</Button>}
    </Card>
  );
}

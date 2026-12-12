import happyArt from "./art/happy.svg";
import normalArt from "./art/normal.svg";
import sadArt from "./art/sad.svg";

export type Mood = "normal" | "happy" | "sad";

/** Tria l'estat del pop: 0 de ratxa → trist; diari d'avui fet → feliç; si no → normal. */
export function moodFor(streak: number, doneToday: boolean): Mood {
  if (streak <= 0) return "sad";
  return doneToday ? "happy" : "normal";
}

const ART: Record<Mood, string> = { normal: normalArt, happy: happyArt, sad: sadArt };

// On va la ratxa dins del dibuix (viewBox 400×220), segons l'estat.
const PLACE: Record<Mood, { x: number; y: number; size: number; stroke: string }> = {
  normal: { x: 278, y: 92, size: 66, stroke: "#24466D" },
  happy: { x: 200, y: 168, size: 56, stroke: "#4f1020" },
  sad: { x: 96, y: 108, size: 72, stroke: "#427CB5" },
};

const COPY: Record<Mood, { title: string; action: string }> = {
  normal: { title: "El pop t’espera", action: "Fes el registre d’avui per mantenir la ratxa." },
  happy: { title: "Registre fet!", action: "El pop està content. Demà, més." },
  sad: { title: "El pop et troba a faltar", action: "Fes el registre d’avui i torna a començar la ratxa." },
};

// Flama en forma de gota, com als conceptes.
const FLAME = "M20 0 C23 13 38 20 38 36 C38 47 30 54 20 54 C9 54 2 47 2 36 C2 28 7 22 12 18 C11 28 15 33 21 34 C15 24 16 11 20 0Z";

export function StreakArt({ mood, streak }: { mood: Mood; streak: number }) {
  const at = PLACE[mood];
  const digits = String(streak);
  // Amplada aproximada de flama + número per centrar el grup.
  const flameW = at.size * 0.62, gap = at.size * 0.12, textW = digits.length * at.size * 0.62;
  const left = at.x - (flameW + gap + textW) / 2;
  const scale = (at.size * 0.82) / 54;
  return (
    <div className="streak-art">
      <img src={ART[mood]} alt="" draggable={false} />
      <svg viewBox="0 0 400 220" aria-hidden="true">
        <defs>
          <filter id={`num-shadow-${mood}`} x="-20%" y="-20%" width="140%" height="160%">
            <feDropShadow dx="0" dy="2.5" stdDeviation="2.5" floodColor="#0b1f3a" floodOpacity=".35" />
          </filter>
        </defs>
        <g filter={`url(#num-shadow-${mood})`} opacity={mood === "sad" ? 0.92 : 1}>
          <path d={FLAME} transform={`translate(${left} ${at.y - at.size * 0.47}) scale(${scale})`}
            fill={mood === "sad" ? "#eaf3fb" : "#fff"} stroke={at.stroke} strokeWidth={6 / scale} strokeLinejoin="round" paintOrder="stroke" />
          <text x={left + flameW + gap} y={at.y + at.size * 0.36} fontSize={at.size} fontWeight={800}
            fontFamily="'Plus Jakarta Sans Variable', 'Plus Jakarta Sans', system-ui, sans-serif"
            fill="#fff" stroke={at.stroke} strokeWidth={7} strokeLinejoin="round" paintOrder="stroke" letterSpacing={-1}>
            {digits}
          </text>
        </g>
      </svg>
    </div>
  );
}

/** Widget de la mascota a Avui: el pop reacciona a la ratxa i al registre d'avui. */
export default function StreakWidget({ streak, doneToday, onOpen }: { streak: number; doneToday: boolean; onOpen: () => void }) {
  const mood = moodFor(streak, doneToday);
  const copy = COPY[mood];
  const days = `${streak} ${streak === 1 ? "dia" : "dies"}`;
  return (
    <button type="button" className={`streak-widget streak-widget--${mood}`} onClick={onOpen} data-testid="streak-widget" data-mood={mood}
      aria-label={`Ratxa de registres: ${days}. ${copy.title}. ${copy.action}`}>
      <StreakArt mood={mood} streak={streak} />
      <span className="streak-widget-caption" aria-hidden="true">
        <strong data-testid="today-streak">{copy.title}</strong>
        <span>{copy.action}</span>
      </span>
    </button>
  );
}

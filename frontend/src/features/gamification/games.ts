import type { Mode } from "./pong";

export const games = {
  pong: { name: "Ping-pong al ritme", subtitle: "Ritme i coordinació" },
  runner: { name: "Camí del bosc", subtitle: "Salts i reflexos" },
  music: { name: "Memòria musical", subtitle: "Memòria i melodia" },
  timer: { name: "Deu segons", subtitle: "Precisió i temps" },
  tap: { name: "Toc-toc", subtitle: "Velocitat dels dits" },
};
export type Game = keyof typeof games;
export const gameIds = Object.keys(games) as Game[];
export type Selection = { game: Game; mode: Mode };
export type Attempts = { used: number; allowed: number; remaining: number; journal: boolean };
export type Overview = {
  day: string;
  /** Today's game: the only one with limited attempts and a ranking for today. */
  daily: Game;
  attempts: Attempts;
  records: (Selection & { best: number; today: number | null })[];
};
export type Result = Selection & { score: number; detail: string; attempt: string; elapsedMs?: number };
export type GameProps = {
  best: Record<Mode, number>;
  initialMode: Mode;
  finish: (score: number, mode: Mode, detail: string, elapsedMs?: number) => void;
};

export function dailyGame(day: string) {
  return gameIds[Math.floor(Date.parse(day) / 86400000) % gameIds.length];
}

export function scoreText(game: Game, value: number) {
  if (game === "runner") return value + " m";
  return value + (value === 1 ? " punt" : " punts");
}

export function recordFor(data: Overview | null, game: Game, mode: Mode) {
  return data?.records.find(row => row.game === game && row.mode === mode);
}

export function attemptsText(remaining: number) {
  if (remaining === 0) return "No et queden intents per al joc diari";
  return remaining === 1 ? "Et queda 1 intent per al joc diari" : `Et queden ${remaining} intents per al joc diari`;
}

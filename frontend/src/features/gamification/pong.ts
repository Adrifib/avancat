export type Side = "left" | "right";
export const modes = {
  Tranquil: { bpm: 80, window: .30, perfect: .125 },
  Clàssic: { bpm: 100, window: .22, perfect: .09 },
};
export type Mode = keyof typeof modes;
const pattern = ["left", "right", "left", "right", "right", "left", "left", "right",
  "left", "left", "right", "left", "right", "right", "left", "right",
  "right", "left", "right", "left", "left", "right", "right", "left"] as const;
export const sideAt = (index: number) => pattern[index % pattern.length];
export const hitBeat = (index: number) => 4 + 2 * index;

// Change tempo on each return. Both animation and audio use these same boundaries.
export function tempo(mode: Mode, hits: number) {
  return Math.min(mode === "Clàssic" ? 190 : 145, modes[mode].bpm + hits * 4);
}

export function timeline(mode: Mode) {
  const segments = [{ beat: 0, seconds: 0, duration: 60 / tempo(mode, 0) }];
  for (let hits = 1; tempo(mode, hits) > tempo(mode, hits - 1); hits++) {
    const beat = hitBeat(hits - 1);
    const previous = segments[segments.length - 1];
    const seconds = previous.seconds + (beat - previous.beat) * previous.duration;
    segments.push({ beat, seconds, duration: 60 / tempo(mode, hits) });
  }
  const reversed = segments.reverse();
  const first = reversed[reversed.length - 1];
  return {
    beatAt(seconds: number) {
      const part = reversed.find(item => item.seconds <= seconds) ?? first;
      return part.beat + (seconds - part.seconds) / part.duration;
    },
    timeAt(beat: number) {
      const part = reversed.find(item => item.beat <= beat) ?? first;
      return part.seconds + (beat - part.beat) * part.duration;
    },
  };
}

export function newMatch() {
  return { played: 0, perfect: 0, points: 0, feedback: "", feedbackBeat: -10, returned: false, miss: "" };
}
export type Match = ReturnType<typeof newMatch>;

export function judge(match: Match, beat: number, mode: Mode, input?: Side): Match {
  const { window, perfect } = modes[mode];
  const remaining = hitBeat(match.played) - beat;
  const delta = -remaining * 60 / tempo(mode, match.played);
  if (match.miss || remaining > 1.35) return match;
  if (delta > window) return { ...match, miss: "Massa tard" };
  if (!input) return match;
  if (delta < -window) return { ...match, miss: "Massa aviat" };
  if (input !== sideAt(match.played)) return { ...match, miss: "Costat incorrecte" };
  const exact = Math.abs(delta) <= perfect;
  return {
    played: match.played + 1,
    perfect: match.perfect + Number(exact),
    points: match.points + (exact ? 100 : 60),
    returned: true, miss: "",
    feedback: exact ? "Perfecte! +100" : "Bon cop! +60",
    feedbackBeat: beat,
  };
}

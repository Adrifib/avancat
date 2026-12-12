const chords = [
  [50, 57, 60, 65, 69], // Dm7
  [46, 53, 57, 62, 65], // B♭maj7
  [41, 53, 57, 60, 67], // Fadd9
  [48, 55, 60, 64, 67], // C
];
const frequency = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

// Use the output clock to put each note on the same timeline as the ball,
// including the device's output delay when the browser reports it.
export class PongMusic {
  private audio = new AudioContext({ latencyHint: "interactive" });
  private output = this.audio.createGain();
  private nextStep = 0;
  private noise: AudioBuffer;

  constructor() {
    this.output.gain.value = .65;
    this.output.connect(this.audio.destination);
    this.noise = this.audio.createBuffer(1, Math.ceil(this.audio.sampleRate * .15), this.audio.sampleRate);
    const samples = this.noise.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
  }

  resume() {
    return this.audio.resume();
  }

  stop() {
    this.output.disconnect();
    void this.audio.close();
  }

  private envelope(time: number, level: number, duration: number) {
    const gain = this.audio.createGain();
    gain.gain.setValueAtTime(0, time);
    gain.gain.linearRampToValueAtTime(level, time + .006);
    gain.gain.exponentialRampToValueAtTime(.0001, time + duration);
    gain.connect(this.output);
    return gain;
  }

  private tone(time: number, hz: number, level: number, duration: number,
               type: OscillatorType = "sine", endHz?: number) {
    const voice = this.audio.createOscillator();
    voice.type = type;
    voice.frequency.setValueAtTime(hz, time);
    if (endHz) voice.frequency.exponentialRampToValueAtTime(endHz, time + duration * .5);
    voice.connect(this.envelope(time, level, duration));
    voice.start(time);
    voice.stop(time + duration);
  }

  private percussion(time: number, snare: boolean) {
    const source = this.audio.createBufferSource();
    source.buffer = this.noise;
    const filter = this.audio.createBiquadFilter();
    filter.type = "highpass";
    filter.frequency.value = snare ? 1600 : 6500;
    source.connect(filter).connect(this.envelope(time, snare ? .16 : .07, snare ? .14 : .055));
    source.start(time);
  }

  private playStep(step: number, time: number, beatSeconds: number) {
    const part = step % 8;
    const bar = Math.floor(step / 8) - 1;
    if (bar < 0) {
      if (part % 2 === 0) this.tone(time, part === 6 ? 990 : 660, .18, .11);
      return;
    }
    const chord = chords[bar % chords.length];
    if (part === 0 || part === 4) {
      this.tone(time, 148, .48, .24, "sine", 47);
      this.tone(time, frequency(chord[0] - 12), .32, beatSeconds * 1.65, "triangle");
      this.tone(time, frequency(chord[4]), .17, .16);
    } else if (part === 2 || part === 6) {
      this.percussion(time, true);
      this.tone(time, 380, .17, .09, "sine", 160);
    } else {
      this.percussion(time, false);
    }
    if (part === 0 || part === 3 || part === 6) {
      for (const note of chord.slice(1, 4)) this.tone(time, frequency(note), .09, beatSeconds * 1.7);
    }
    if (part === 1 || part === 5 || (part === 7 && bar % 2)) {
      const melody = part === 1 ? 3 : part === 5 ? 4 : 2;
      this.tone(time, frequency(chord[melody] + (bar >= 4 && bar < 8 ? 12 : 0)), .105, .33, "triangle");
    }
  }

  hit(perfect: boolean) {
    const time = this.audio.currentTime;
    this.tone(time, 920, .2, .085, "sine", 490);
    if (perfect) this.tone(time + .035, 1320, .08, .17);
  }

  schedule(beat: number, timeAt: (beat: number) => number) {
    if (this.audio.state !== "running") return;
    const stamp = this.audio.getOutputTimestamp?.();
    const audibleTime = stamp?.performanceTime && stamp.contextTime !== undefined
      ? stamp.contextTime + (performance.now() - stamp.performanceTime) / 1000
      : this.audio.currentTime - (this.audio.outputLatency || 0);
    // Look ahead so rendering jitter doesn't change the rhythm. Skip stale notes.
    this.nextStep = Math.max(this.nextStep, Math.ceil(beat * 2 - .05));
    while (this.nextStep / 2 < beat + .75) {
      const stepBeat = this.nextStep / 2;
      const time = audibleTime + timeAt(stepBeat) - timeAt(beat);
      const beatSeconds = timeAt(stepBeat + 1) - timeAt(stepBeat);
      if (time >= this.audio.currentTime - .03) {
        this.playStep(this.nextStep, Math.max(time, this.audio.currentTime), beatSeconds);
      }
      this.nextStep++;
    }
  }
}

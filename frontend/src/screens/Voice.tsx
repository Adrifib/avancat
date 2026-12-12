import { Check, Mic, Square, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiError, api, errorMessage, write } from "../api";
import { EMOJI, SHORT, groupsFor, optionsFor } from "../symptoms";
import type { CatalogItem, Daily, Session, Values, VoiceResult, VoiceStatus } from "../types";
import { Button, ErrorState, Loading } from "../ui";
import { useDialog } from "../ui/useDialog";
import CheckinForm from "./CheckinForm";
import "./Voice.css";

type Step =
  | { kind: "starting" }
  | { kind: "recording" }
  | { kind: "processing" }
  | { kind: "review"; result: VoiceResult }
  | { kind: "form"; draft: Daily }
  | { kind: "error"; message: string }
  | { kind: "saved" };

/** What the person will confirm: heard symptoms (value null = not chosen yet) plus the two day-level answers. */
type Answers = { values: Values; usual: boolean; worsening: boolean | null };


export function voiceSupported() {
  return typeof MediaRecorder !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);
}

/** Records one message, shows what was understood and saves only after an explicit confirmation. */
export default function Voice({ session, catalog, existing, status, onSaved, onClose }: {
  session: Session;
  catalog: CatalogItem[];
  existing: Daily | null;
  status: VoiceStatus;
  onSaved: (entry: Daily) => void;
  onClose: () => void;
}) {
  const ORDER = groupsFor(catalog).flatMap((group) => group.items);
  const dialog = useDialog<HTMLDivElement>(onClose);
  const [step, setStep] = useState<Step>({ kind: "starting" });
  const [answers, setAnswers] = useState<Answers>({ values: {}, usual: false, worsening: null });
  const [seconds, setSeconds] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const request = useRef<AbortController | null>(null);
  // Each recording attempt gets a number; anything that finishes for an older one is ignored.
  const attempt = useRef(0);
  const meter = useRef<HTMLSpanElement>(null);
  // While listening it is a small panel at the bottom, so the options on the page stay in sight.
  const compact = step.kind === "starting" || step.kind === "recording" || step.kind === "processing";

  function release() {
    attempt.current += 1;
    request.current?.abort();
    const current = recorder.current;
    recorder.current = null;
    if (current) {
      current.onstop = null;
      if (current.state !== "inactive") current.stop();
      current.stream.getTracks().forEach((track) => track.stop());
    }
  }

  async function start() {
    release();
    const mine = attempt.current;
    setFailure(null);
    setSeconds(0);
    setStep({ kind: "starting" });
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      if (mine === attempt.current) {
        setStep({ kind: "error", message: "No puc fer servir el micròfon. Revisa el permís de l’aplicació o del navegador o fes el registre a mà." });
      }
      return;
    }
    if (mine !== attempt.current) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    const chunks: Blob[] = [];
    const failed = () => {
      stream.getTracks().forEach((track) => track.stop());
      if (mine !== attempt.current) return;
      if (recorder.current) recorder.current.onstop = null;
      recorder.current = null;
      setStep({ kind: "error", message: "No s’ha pogut gravar. Torna-ho a provar o fes el registre a mà." });
    };
    try {
      const next = new MediaRecorder(stream, { audioBitsPerSecond: 32_000 });
      next.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      next.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        recorder.current = null;
        void send(new Blob(chunks, { type: next.mimeType || chunks[0]?.type || "audio/webm" }), mine);
      };
      recorder.current = next;
      next.onerror = failed;
      next.start();
      setStep({ kind: "recording" });
    } catch {
      failed();
    }
  }

  function stop() {
    if (recorder.current?.state === "recording") {
      recorder.current.stop();
      setStep({ kind: "processing" });
    }
  }

  async function send(audio: Blob, mine: number) {
    setStep({ kind: "processing" });
    const controller = new AbortController();
    request.current = controller;
    try {
      const result = await api<VoiceResult>("/assistant/voice", {
        method: "POST", body: audio, signal: controller.signal,
        // Some browsers report a video/* container for audio-only recordings.
        headers: { "Content-Type": audio.type.replace(/^video\//, "audio/") },
      });
      if (mine !== attempt.current) return;
      const values: Values = { ...result.values };
      for (const id of result.mentioned) values[id] = null;
      setAnswers({ values, usual: result.usual, worsening: result.worsening });
      setStep({ kind: "review", result });
    } catch (error) {
      if (mine !== attempt.current) return;
      if (error instanceof ApiError && error.status === 401) onClose();
      else setStep({ kind: "error", message: errorMessage(error) });
    }
  }

  useEffect(() => {
    void start();
    return release;
    // Only on open: recording restarts are explicit actions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (step.kind !== "recording") return;
    const timer = window.setInterval(() => setSeconds((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [step.kind]);

  useEffect(() => {
    if (step.kind === "recording" && seconds >= status.max_seconds) stop();
  });

  // The bars follow the microphone level, so it is visible that the app is listening.
  useEffect(() => {
    const stream = recorder.current?.stream;
    if (step.kind !== "recording" || !stream || !window.AudioContext) return;
    const context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    context.createMediaStreamSource(stream).connect(analyser);
    void context.resume();
    const samples = new Uint8Array(analyser.fftSize);
    let frame = 0;
    const draw = () => {
      analyser.getByteTimeDomainData(samples);
      const power = samples.reduce((sum, sample) => sum + (sample - 128) ** 2, 0) / samples.length;
      meter.current?.style.setProperty("--level", Math.min(1, Math.sqrt(power) / 48).toFixed(2));
      frame = requestAnimationFrame(draw);
    };
    draw();
    return () => {
      cancelAnimationFrame(frame);
      void context.close();
    };
  }, [step.kind]);

  // Keep keyboard and screen-reader focus inside the sheet when its content changes.
  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>("h2")?.focus();
  }, [step.kind, dialog]);

  /** Only what was heard and confirmed: anything not said stays unanswered, never copied from an earlier entry. */
  function draft(): Daily {
    const chosen = Object.fromEntries(Object.entries(answers.values).filter(([, value]) => value != null));
    return {
      date: session.today,
      timezone: session.profile.timezone,
      values: chosen,
      usual: answers.usual,
      worsening: answers.worsening,
      complete: false,
      weather: null,
      updated_at: "",
    };
  }

  async function confirm() {
    setBusy(true);
    setFailure(null);
    const { values, usual, worsening } = draft();
    try {
      onSaved(await write<Daily>(`/daily/${session.today}`, { values, usual, worsening }));
      setStep({ kind: "saved" });
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  const heard = ORDER.filter((id) => id in answers.values)
    .map((id) => catalog.find((item) => item.id === id))
    .filter((item): item is CatalogItem => Boolean(item));
  const missing = heard.some((item) => answers.values[item.id] == null);
  const nothing = !heard.some((item) => answers.values[item.id] != null) && !answers.usual && answers.worsening === null;

  function setValue(id: string, value: number | null) {
    setAnswers((current) => ({ ...current, values: { ...current.values, [id]: value } }));
  }

  function removeValue(id: string) {
    setAnswers((current) => {
      const values = { ...current.values };
      delete values[id];
      return { ...current, values };
    });
  }

  return (
    <div className={compact ? "voice-dock" : "sheet voice-sheet"} role="dialog" aria-modal={!compact} aria-labelledby="voice-title" ref={dialog}>
      <div className={`${compact ? "voice-dock-body" : "sheet-body"} stack voice`} data-testid="voice-sheet">
        <header className="sheet-head">
          {step.kind === "recording" && (
            <span className="voice-meter" ref={meter} aria-hidden="true"><i /><i /><i /><i /><i /></span>
          )}
          <h2 id="voice-title" tabIndex={-1}>
            {step.kind === "recording" ? "T’escolto"
                : step.kind === "review" ? "He entès això"
                  : step.kind === "form" ? "Revisa el registre"
                    : step.kind === "saved" ? "Desat" : "Com et trobes?"}
          </h2>
          <Button variant="ghost" className="btn-icon" onClick={onClose} aria-label="Tanca"><X size={28} aria-hidden="true" /></Button>
        </header>

        {step.kind === "starting" && <Loading label="Obrint el micròfon…" />}

        {step.kind === "recording" && (
          <>
            <p className="voice-topics">
              <strong>Pots explicar:</strong> {ORDER.map((id) => catalog.find((item) => item.id === id))
                .filter((item): item is CatalogItem => Boolean(item))
                .map((item) => (SHORT[item.id] ?? item.label).toLowerCase()).join(" · ")}
            </p>
            <button type="button" className="voice-stop" onClick={stop} data-testid="voice-stop">
              <Square size={24} fill="currentColor" aria-hidden="true" />Ja està
            </button>
            <p className="voice-time">{seconds} s de {status.max_seconds} s · L’àudio no es desa.</p>
          </>
        )}

        {step.kind === "processing" && <Loading label="Estic entenent el que has dit… Pot trigar uns 15 segons." />}

        {step.kind === "error" && (
          <>
            <ErrorState message={step.message} />
            {voiceSupported() && <Button className="btn-block voice-big" onClick={() => void start()}><Mic size={24} aria-hidden="true" />Torna a parlar</Button>}
            <Button variant="secondary" className="btn-block voice-big" onClick={() => setStep({ kind: "form", draft: existing ?? draft() })}>Fes el registre a mà</Button>
          </>
        )}

        {step.kind === "review" && (
          <>
            <blockquote className="voice-quote" data-testid="voice-transcript">«{step.result.transcript}»</blockquote>
            {heard.length === 0 && !answers.usual && answers.worsening === null && (
              <p className="voice-none" role="status" data-testid="voice-none"><strong>No he reconegut cap símptoma.</strong> Pots tornar a parlar o marcar-lo a mà amb els botons d’aquí sota.</p>
            )}
            <ul className="voice-list">
              {heard.map((item) => (
                <li key={item.id} className={answers.values[item.id] == null ? "voice-item voice-missing" : "voice-item"} data-testid={`voice-item-${item.id}`}>
                  <div className="voice-item-head">
                    <strong id={`voice-${item.id}`}><span aria-hidden="true">{EMOJI[item.id]} </span>{item.label}</strong>
                    <Button variant="ghost" className="btn-icon" aria-label={`Treu ${item.label}`} onClick={() => removeValue(item.id)}><Trash2 size={22} aria-hidden="true" /></Button>
                  </div>
                  {answers.values[item.id] == null && <p className="voice-ask">Com és? Tria-ho (si no, no es desa).</p>}
                  <div className="chips" role="radiogroup" aria-labelledby={`voice-${item.id}`}>
                    {optionsFor(item).map((option) => {
                      const on = answers.values[item.id] === option.value;
                      return (
                        <button key={option.value} type="button" role="radio" aria-checked={on} className={`chip${on ? " chip-on" : ""}`}
                          onClick={() => setValue(item.id, option.value)}>
                          {on && <Check size={18} aria-hidden="true" />}{option.label}
                        </button>
                      );
                    })}
                  </div>
                </li>
              ))}
              {answers.usual && (
                <li className="voice-item">
                  <div className="voice-item-head">
                    <strong>Avui estic com sempre</strong>
                    <Button variant="ghost" className="btn-icon" aria-label="Treu «com sempre»" onClick={() => setAnswers({ ...answers, usual: false })}><Trash2 size={22} aria-hidden="true" /></Button>
                  </div>
                </li>
              )}
              {answers.worsening !== null && (
                <li className="voice-item">
                  <div className="voice-item-head">
                    <strong id="voice-worsening">Empitjorament respecte a l’habitual</strong>
                    <Button variant="ghost" className="btn-icon" aria-label="Treu l’empitjorament" onClick={() => setAnswers({ ...answers, worsening: null })}><Trash2 size={22} aria-hidden="true" /></Button>
                  </div>
                  <div className="chips" role="radiogroup" aria-labelledby="voice-worsening">
                    {([[true, "Sí"], [false, "No"]] as const).map(([value, label]) => (
                      <button key={label} type="button" role="radio" aria-checked={answers.worsening === value}
                        className={`chip${answers.worsening === value ? " chip-on" : ""}`} onClick={() => setAnswers({ ...answers, worsening: value })}>
                        {answers.worsening === value && <Check size={18} aria-hidden="true" />}{label}
                      </button>
                    ))}
                  </div>
                </li>
              )}
            </ul>
            {existing && <p className="note">En desar, se substitueix el registre d’avui: el que no hagis dit quedarà en blanc.</p>}
            {failure && <ErrorState message={failure} />}
            {!nothing && (
              <Button className="btn-block voice-big" disabled={busy} data-testid="voice-confirm" onClick={() => void confirm()}>
                <Check size={24} aria-hidden="true" />{busy ? "Desant…" : missing ? "Desa el que està marcat" : "Sí, desa-ho"}
              </Button>
            )}
            <Button variant="secondary" className="btn-block voice-big" disabled={busy} onClick={() => void start()}><Mic size={24} aria-hidden="true" />Torna a parlar</Button>
            <Button variant="ghost" className="btn-block" disabled={busy} data-testid="voice-edit" onClick={() => setStep({ kind: "form", draft: draft() })}>Afegir o corregir més coses</Button>
            <p className="note">Si et trobes molt malament, contacta amb el teu equip sanitari. En una emergència, truca al 112.</p>
          </>
        )}

        {step.kind === "form" && (
          <CheckinForm session={session} catalog={catalog} date={session.today} existing={step.draft} submitLabel="Desa el registre" textAssistant={false}
            onSaved={(entry) => { onSaved(entry); setStep({ kind: "saved" }); }} />
        )}

        {step.kind === "saved" && (
          <>
            <p className="saved-msg" role="status"><Check size={24} aria-hidden="true" /> Registre desat. Gràcies!</p>
            <Button className="btn-block voice-big" data-testid="voice-done" onClick={onClose}>Tanca</Button>
          </>
        )}
      </div>
    </div>
  );
}

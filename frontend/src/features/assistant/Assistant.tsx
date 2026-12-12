import { Mic, Square, Wand2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatLongDate } from "../../format";
import { optionsFor, valueLabel } from "../../symptoms";
import type { CatalogItem, Values } from "../../types";
import { Button } from "../../ui";
import { extract, toPatch } from "./extract";
import type { Extraction } from "./extract";
import { hasSpeech, startDictation, voiceRoute } from "./voice";
import type { Dictation, VoiceError, VoiceLang, VoiceRoute } from "./voice";
import "./assistant.css";

const ERRORS: Record<VoiceError, string> = {
  denied: "No hi ha permís per fer servir el micròfon. El text es conserva: pots continuar escrivint.",
  unsupported: "Aquest navegador no permet dictar. Pots escriure, o fer servir el micròfon del teclat del mòbil.",
  network: "El dictat ha perdut la connexió. El text es conserva: pots tornar-ho a provar o escriure.",
  "no-speech": "No s’ha sentit res. Torna-ho a provar o escriu-ho.",
  language: "Aquest idioma no està disponible per dictar en aquest dispositiu. Prova l’altre idioma o escriu-ho.",
  other: "El dictat s’ha aturat. El text es conserva: pots continuar escrivint.",
};

type Choice = "" | "skip" | `${number}`;

/**
 * Write or dictate how you feel, review the proposed fields and apply them to the form.
 * It never saves: the person still presses «Desar el registre» (same PUT /daily/{date}).
 */
export default function Assistant({ catalog, values, date, today, onApply, onClose }: {
  catalog: CatalogItem[];
  values: Values;
  date: string;
  today: string;
  onApply: (patch: Record<string, number>) => void;
  onClose: () => void;
}) {
  const byId = useMemo(() => new Map(catalog.map((item) => [item.id, item])), [catalog]);
  const [text, setText] = useState("");
  const [lang, setLang] = useState<VoiceLang>("ca-ES");
  // The engine is only queried when the person presses «Dicta» (some browsers misbehave if asked early).
  const [route, setRoute] = useState<VoiceRoute | null>(() => (hasSpeech() ? null : "unsupported"));
  const [acknowledged, setAcknowledged] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState<VoiceError | null>(null);
  const [result, setResult] = useState<Extraction | null>(null);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const dictation = useRef<Dictation | null>(null);
  const before = useRef("");
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => { title.current?.focus(); }, []);
  useEffect(() => () => dictation.current?.cancel(), []);

  async function listen() {
    if (route === "unsupported") return;
    const effective = route ?? await voiceRoute(lang);
    if (effective !== route) setRoute(effective);
    if (effective === "unsupported") return;
    if (effective === "remote" && !acknowledged) return; // the acknowledgement appears below
    startListening(effective);
  }

  function startListening(effective: Exclude<VoiceRoute, "unsupported">) {
    setVoiceError(null);
    before.current = text ? `${text.trim()} ` : "";
    setListening(true);
    dictation.current = startDictation({
      lang, route: effective,
      onText: (heard) => { setText(`${before.current}${heard}`); setResult(null); },
      onError: setVoiceError,
      onEnd: () => { setListening(false); dictation.current = null; },
    });
  }

  function cancelDictation() {
    dictation.current?.cancel();
    setText(before.current.trim());
  }

  function review() {
    dictation.current?.stop();
    const extraction = extract(text, byId.keys());
    setResult(extraction);
    setChoices(Object.fromEntries(extraction.findings.map((finding) => [finding.id, finding.value == null ? "" : `${finding.value}` as Choice])));
  }

  function apply() {
    const numeric: Record<string, number | null> = {};
    for (const [id, choice] of Object.entries(choices)) numeric[id] = choice === "" || choice === "skip" ? null : Number(choice);
    onApply(toPatch(numeric));
  }

  function close() {
    dictation.current?.cancel();
    onClose();
  }

  const chosen = Object.values(choices).filter((choice) => choice !== "" && choice !== "skip").length;
  const remote = route === "remote";

  return (
    <section className="assistant" data-testid="assistant" aria-labelledby="assistant-title"
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); } }}>
      <div className="assistant-head">
        <h3 id="assistant-title" ref={title} tabIndex={-1}>Explica-ho amb les teves paraules</h3>
        <Button variant="ghost" className="btn-icon" onClick={close} aria-label="Tanca l’assistent"><X size={20} aria-hidden="true" /></Button>
      </div>
      <p className="note">Escriu o dicta com et trobes. Et proposarem camps del registre perquè els revisis. No es desa res fins que premis «Desar el registre», i no guardem ni l’àudio ni el text.</p>
      {date !== today && <p className="assistant-warning" role="note">Aquest registre és del {formatLongDate(date)}. Les frases s’aplicaran a aquest dia.</p>}

      <label className="field">Com et trobes?
        <textarea data-testid="assistant-text" rows={4} maxLength={1000} value={text} readOnly={listening}
          placeholder="Per exemple: avui estic molt cansada i he dormit malament."
          onChange={(event) => { setText(event.target.value); setResult(null); }} />
      </label>

      <div className="assistant-voice">
        <label className="field assistant-lang">Idioma del dictat
          <select value={lang} disabled={listening} onChange={(event) => { setLang(event.target.value as VoiceLang); setRoute(hasSpeech() ? null : "unsupported"); }}>
            <option value="ca-ES">Català</option><option value="es-ES">Castellano</option>
          </select>
        </label>
        {route === "unsupported" && <p className="note" data-testid="assistant-voice-unsupported">{ERRORS.unsupported}</p>}
        {remote && !listening && (
          <label className="toggle">
            <input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} />
            <span>Entenc que aquest navegador pot enviar l’àudio a un servei extern per transcriure’l. Només hi diré dades fictícies.</span>
          </label>
        )}
        {route === "local" && <p className="note">El dictat es fa al dispositiu.</p>}
        {route !== "unsupported" && (listening ? (
          <div className="row">
            <Button variant="secondary" data-testid="assistant-stop" onClick={() => dictation.current?.stop()}><Square size={18} aria-hidden="true" />Atura</Button>
            <Button variant="ghost" onClick={cancelDictation}>Descarta el dictat</Button>
          </div>
        ) : (
          <Button variant="secondary" data-testid="assistant-dictate" disabled={remote && !acknowledged} onClick={() => void listen()}>
            <Mic size={18} aria-hidden="true" />Dicta
          </Button>
        ))}
        <p className="note" role="status" aria-live="polite">{listening ? "Escoltant… Prem «Atura» quan acabis." : ""}</p>
        {voiceError && <p className="assistant-warning" role="alert" data-testid="assistant-voice-error">{ERRORS[voiceError]}</p>}
      </div>

      <Button data-testid="assistant-analyze" disabled={!text.trim() || listening} onClick={review}>
        <Wand2 size={18} aria-hidden="true" />Revisa la proposta
      </Button>

      {result && (
        <div className="assistant-review" data-testid="assistant-review" aria-live="polite">
          {result.findings.length === 0
            ? <p>No hi he trobat cap camp del registre. Pots escriure-ho d’una altra manera o omplir el registre directament.</p>
            : <p>Revisa cada proposta. Només s’aplicaran les que tinguin un valor triat.</p>}
          <ul className="assistant-findings">
            {result.findings.map((finding) => {
              const item = byId.get(finding.id)!;
              const current = values[finding.id];
              const choice = choices[finding.id] ?? "";
              const replaces = current != null && choice !== "" && choice !== "skip" && Number(choice) !== current;
              return (
                <li key={finding.id} data-testid={`assistant-finding-${finding.id}`}>
                  <label className="field">{item.label}
                    <select aria-label={item.label} value={choice}
                      onChange={(event) => setChoices({ ...choices, [finding.id]: event.target.value as Choice })}>
                      <option value="">Tria un valor</option>
                      {optionsFor(item).map((option) => <option key={option.value} value={`${option.value}`}>{option.label}</option>)}
                      <option value="skip">No ho apliquis</option>
                    </select>
                  </label>
                  <p className="note">«{finding.evidence}»{finding.note ? ` · ${finding.note}` : ""}</p>
                  {current != null && <p className={replaces ? "assistant-warning" : "note"}>
                    Ara al registre: {valueLabel(item, current)}{replaces ? ". Si l’apliques, el substituirà." : "."}
                  </p>}
                </li>
              );
            })}
          </ul>
          {result.notes.length > 0 && <ul className="assistant-notes">{result.notes.map((note) => <li key={note} className="note">{note}</li>)}</ul>}
          <div className="row">
            <Button data-testid="assistant-apply" disabled={chosen === 0} onClick={apply}>Aplica {chosen === 1 ? "1 camp" : `${chosen} camps`} al registre</Button>
            <Button variant="ghost" data-testid="assistant-cancel" onClick={close}>Cancel·la</Button>
          </div>
        </div>
      )}
    </section>
  );
}

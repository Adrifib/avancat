import { FileText, Mail, Phone, Pill, Send, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ApiError, api, errorMessage, write } from "../../api";
import { formatDateTime } from "../../format";
import type { CareMessage, MedicationKind, MedicationRequest, PatientContact, RelationDetail } from "../../types";
import { Button, Empty, ErrorState, Loading } from "../../ui";
import { useDialog } from "../../ui/useDialog";
import { useLoad } from "../../ui/useLoad";
import { CommunityAuthor } from "../forum/CommunityIdentity";
import "./care.css";

const KINDS: Record<MedicationKind, string> = { renewal: "Renovació", new: "Nova", change: "Canvi", other: "Altres" };
const REQUEST_STATUS: Record<MedicationRequest["status"], string> = {
  pending: "Pendent", accepted: "Acceptada", rejected: "Rebutjada", needs_visit: "Cal una visita", cancelled: "Cancel·lada",
};
const PREFERRED: Record<PatientContact["preferred"], string> = { chat: "Xat", phone: "Telèfon", email: "Correu" };
/** Xat en directe: interval entre lectures, marge enrere del cursor i mida de pàgina del servidor. */
const LIVE_MS = 1_500;
const LIVE_OVERLAP_MS = 5_000;
const LIVE_PAGE = 200;

const base = (relation: RelationDetail) => `/care/relations/${encodeURIComponent(relation.id)}`;

/** Fitxa d'una relació activa: xat, peticions de medicació, contacte i informes. Sense dades clíniques. */
export default function CareSheet({ id, onClose, onChange }: { id: string; onClose: () => void; onChange: () => void }) {
  const dialog = useDialog<HTMLDivElement>(onClose);
  const { data: relation, error, loading, reload, setData: setRelation } = useLoad(() => api<RelationDetail>(`/care/relations/${encodeURIComponent(id)}`), [id]);
  const [confirm, setConfirm] = useState(false);
  const [failure, setFailure] = useState("");

  async function revoke() {
    try {
      await write(`/care/relations/${encodeURIComponent(id)}`, { action: "revoke" });
      // La relació revocada desapareix: es tanca la fitxa i es refresquen les llistes.
      setConfirm(false);
      onChange();
      onClose();
    } catch (problem) {
      setFailure(errorMessage(problem));
    }
  }

  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="care-title" ref={dialog} data-testid="care-sheet">
      <div className="sheet-body stack">
        <header className="sheet-head">
          <h2 id="care-title" tabIndex={-1}>{relation ? <CommunityAuthor author={relation.counterpart} withAvatar size={44} /> : "Professional"}</h2>
          <Button variant="ghost" className="btn-icon" onClick={onClose} aria-label="Torna"><X size={22} aria-hidden="true" /></Button>
        </header>
        {loading && !relation && <Loading />}
        {error && <ErrorState message={error} onRetry={reload} />}
        {failure && <ErrorState message={failure} />}
        {relation && relation.status === "pending" && (
          <p className="note" data-testid="care-closed">La relació encara no està activa: el xat, les peticions i el contacte s’obriran quan s’accepti.</p>
        )}
        {relation && relation.status === "active" && (
          <>
            <p className="note">Aquest professional no veu el teu diari, episodis, prediccions ni costos: només el que escriguis aquí{relation.reports.shared ? " i els informes setmanals i de brot que comparteixes" : ""}.</p>
            {/* Sense accés (revocada pel professional): es treu la fitxa antiga i es torna a llegir la relació. */}
            <Chat relation={relation} onLost={() => { setRelation(null); onChange(); void reload(); }} />
            <Requests relation={relation} onChange={onChange} />
            <Contact relation={relation} onSaved={() => void reload()} />
            <section className="card stack" aria-labelledby="care-reports-title" data-testid="care-reports">
              <h3 id="care-reports-title"><FileText size={18} aria-hidden="true" /> Informes</h3>
              {relation.reports.shared
                ? <p data-testid="care-reports-shared">{relation.counterpart.username} pot veure els teus informes setmanals i de brot. Els tens tots a Diari → «Informes mèdics».</p>
                : <p data-testid="care-reports-locked"><span className="care-pill">No compartits</span> Si vols que {relation.counterpart.username} vegi els teus informes, activa «Informes» als permisos d’aquesta relació a Perfil.</p>}
            </section>
            {confirm ? (
              <div className="stack">
                <p>Si revoques la relació es tancaran el xat, les peticions i el contacte amb aquest professional.</p>
                <div className="row">
                  <Button variant="danger" onClick={() => void revoke()} data-testid="care-revoke-confirm">Revoca la relació</Button>
                  <Button variant="ghost" onClick={() => setConfirm(false)}>Cancel·la</Button>
                </div>
              </div>
            ) : <Button variant="ghost" onClick={() => setConfirm(true)} data-testid="care-revoke">Revoca la relació</Button>}
          </>
        )}
        <Button variant="secondary" onClick={onClose}>Torna</Button>
      </div>
    </div>
  );
}

type Timed = { id: string; created_at: string };
type Thread<T> = { path: string; list: T[] | null; error: string };
const stamp = (value: string) => Date.parse(value) || 0;
const byTime = (a: Timed, b: Timed) => stamp(a.created_at) - stamp(b.created_at) || a.id.localeCompare(b.id);

/** Uneix per id (sense duplicats) i ordena per data: l'ordre d'arribada no importa. */
function mergeMessages<T extends Timed>(current: T[] | null, incoming: T[]): T[] {
  if (!current) return [...new Map(incoming.map((item) => [item.id, item])).values()].sort(byTime);
  const known = new Set(current.map(({ id }) => id));
  const fresh = incoming.filter(({ id }) => !known.has(id));
  return fresh.length ? [...current, ...fresh].sort(byTime) : current;
}

/**
 * Xat en directe sense push: lectura incremental cada ~1,5 s (cadena de timeouts, mai dues peticions alhora),
 * immediata en tornar el focus o la connexió, aturada si la pestanya està amagada, en tancar o en perdre l'accés.
 * El cursor només avança amb el que retorna la lectura (mai amb un enviament) i es demana amb un marge enrere:
 * els duplicats es descarten per id, així dos missatges simultanis no es perden.
 */
function useLiveMessages<T extends Timed>(path: string, onLost?: () => void) {
  const [thread, setThread] = useState<Thread<T> | null>(null);
  const lost = useRef(onLost);
  const poke = useRef<() => void>(() => undefined);
  useEffect(() => { lost.current = onLost; }, [onLost]);

  useEffect(() => {
    let alive = true;
    let cursor: number | null = null;
    let inFlight: AbortController | null = null;
    let again = false;
    let timer: number | undefined;
    const update = (change: (current: Thread<T> | null) => Thread<T>) =>
      setThread((current) => change(current?.path === path ? current : null));
    const schedule = (delay: number) => {
      window.clearTimeout(timer);
      if (alive) timer = window.setTimeout(() => void tick(), delay);
    };

    async function tick() {
      if (!alive) return;
      if (inFlight) { again = true; return; }
      if (document.hidden) return; // es reprèn amb visibilitychange
      const controller = new AbortController();
      inFlight = controller;
      again = false;
      let more = false;
      try {
        const after = cursor === null ? "" : `?after=${encodeURIComponent(new Date(cursor - LIVE_OVERLAP_MS).toISOString())}`;
        const incoming = await api<T[]>(`${path}${after}`, { signal: controller.signal });
        if (!alive) return;
        const before = cursor;
        for (const item of incoming) cursor = Math.max(cursor ?? 0, stamp(item.created_at));
        more = incoming.length >= LIVE_PAGE && cursor !== before;
        update((current) => ({ path, list: mergeMessages(current?.list ?? null, incoming), error: "" }));
      } catch (failure) {
        if (!alive) return;
        if (failure instanceof ApiError && [403, 404, 409].includes(failure.status)) {
          alive = false; // sense accés: es treu el fil i no es torna a preguntar
          update(() => ({ path, list: null, error: errorMessage(failure) }));
          lost.current?.();
          return;
        }
        update((current) => ({ path, list: current?.list ?? null, error: errorMessage(failure) }));
      } finally {
        if (inFlight === controller) inFlight = null;
      }
      schedule(again || more ? 0 : LIVE_MS);
    }

    const now = () => {
      if (!alive || document.hidden) return;
      window.clearTimeout(timer);
      void tick();
    };
    poke.current = now;
    document.addEventListener("visibilitychange", now);
    window.addEventListener("focus", now);
    window.addEventListener("online", now);
    void tick();
    return () => {
      alive = false;
      window.clearTimeout(timer);
      inFlight?.abort();
      document.removeEventListener("visibilitychange", now);
      window.removeEventListener("focus", now);
      window.removeEventListener("online", now);
      poke.current = () => undefined;
    };
  }, [path]);

  const current = thread?.path === path ? thread : null;
  const add = useCallback((item: T) => {
    setThread((state) => {
      const mine = state?.path === path ? state : null;
      return { path, list: mergeMessages(mine?.list ?? null, [item]), error: "" };
    });
  }, [path]);
  const fail = useCallback((text: string) => {
    setThread((state) => ({ path, list: state?.path === path ? state.list : null, error: text }));
  }, [path]);
  const retry = useCallback(() => poke.current(), []);
  return { messages: current?.list ?? null, error: current?.error ?? "", add, fail, retry };
}

function Chat({ relation, onLost }: { relation: RelationDetail; onLost: () => void }) {
  const { messages, error, add, fail, retry } = useLiveMessages<CareMessage>(`${base(relation)}/messages`, onLost);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  const stick = useRef(true);
  const lastId = messages && messages.length ? messages[messages.length - 1].id : null;
  const lastMine = messages && messages.length ? messages[messages.length - 1].mine : false;

  // Només baixa sola si ja s'era a baix o el missatge és propi: llegir l'historial no salta.
  useEffect(() => {
    const node = list.current;
    if (node && (stick.current || lastMine)) node.scrollTop = node.scrollHeight;
  }, [lastId, lastMine]);

  async function send(event: FormEvent) {
    event.preventDefault();
    const text = body.trim();
    if (!text || busy) return;
    setBusy(true);
    try {
      add(await write<CareMessage>(`${base(relation)}/messages`, { body: text }, "POST"));
      // Només s'esborra si no s'ha seguit escrivint mentre s'enviava.
      setBody((current) => (current.trim() === text ? "" : current));
    } catch (failure) {
      fail(errorMessage(failure));
      if (failure instanceof ApiError && [403, 404, 409].includes(failure.status)) onLost();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="care-chat-title" data-testid="care-chat">
      <div className="care-head">
        <h3 id="care-chat-title">Xat directe</h3>
        <span className="note" data-testid="care-chat-live">S’actualitza automàticament</span>
      </div>
      {messages === null && !error && <Loading />}
      {messages && messages.length === 0 && <Empty>Encara no hi ha missatges.</Empty>}
      {messages && messages.length > 0 && (
        <ol className="care-messages" aria-live="polite" ref={list}
          onScroll={(event) => { const node = event.currentTarget; stick.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48; }}>
          {messages.map((message) => (
            <li key={message.id} className={message.mine ? "care-message care-message-mine" : "care-message"}>
              <span className="sr-only">{message.mine ? "Tu" : relation.counterpart.username}: </span>
              <p>{message.body}</p>
              <time className="note" dateTime={message.created_at}>{formatDateTime(message.created_at)}</time>
            </li>
          ))}
        </ol>
      )}
      {error && <ErrorState message={error} onRetry={retry} />}
      <form className="care-chat-form" onSubmit={send}>
        <label className="sr-only" htmlFor="care-chat-body">Missatge per a {relation.counterpart.username}</label>
        <textarea id="care-chat-body" rows={2} maxLength={2000} value={body} onChange={(event) => setBody(event.target.value)}
          placeholder="Escriu un missatge" data-testid="care-chat-body" />
        <Button type="submit" disabled={busy || !body.trim()} data-testid="care-chat-send" aria-label="Envia el missatge">
          <Send size={18} aria-hidden="true" />
        </Button>
      </form>
      <p className="note">No facis servir el xat per a urgències. En una emergència a Espanya, truca al 112.</p>
    </section>
  );
}

function Requests({ relation, onChange }: { relation: RelationDetail; onChange: () => void }) {
  const { data, error, loading, reload } = useLoad(() => api<MedicationRequest[]>(`${base(relation)}/medication-requests`), [relation.id]);
  const [kind, setKind] = useState<MedicationKind>("renewal");
  const [medication, setMedication] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [failure, setFailure] = useState("");

  async function run(task: () => Promise<unknown>, success: string) {
    setBusy(true);
    setFailure("");
    setStatus("");
    try {
      await task();
      setStatus(success);
      await reload();
      onChange();
    } catch (problem) {
      setFailure(errorMessage(problem));
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!medication.trim()) return;
    void run(async () => {
      await write(`${base(relation)}/medication-requests`, { kind, medication: medication.trim(), note: note.trim() }, "POST");
      setMedication("");
      setNote("");
    }, "Petició enviada.");
  }

  return (
    <section className="card stack" aria-labelledby="care-requests-title" data-testid="care-requests">
      <h3 id="care-requests-title"><Pill size={18} aria-hidden="true" /> Peticions de medicació</h3>
      <p className="note safety">És una sol·licitud administrativa; l’app no recomana medicació.</p>
      <form className="stack" onSubmit={submit}>
        <label className="field">Tipus
          <select aria-label="Tipus" value={kind} onChange={(event) => setKind(event.target.value as MedicationKind)} disabled={busy}>
            {Object.entries(KINDS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="field">Medicament
          <input value={medication} maxLength={120} required disabled={busy} onChange={(event) => setMedication(event.target.value)}
            data-testid="care-med-name" />
        </label>
        <label className="field">Nota (opcional)
          <textarea rows={2} value={note} maxLength={1000} disabled={busy} onChange={(event) => setNote(event.target.value)} />
        </label>
        <div className="row"><Button type="submit" variant="secondary" disabled={busy || !medication.trim()} data-testid="care-med-send">Envia la petició</Button></div>
      </form>
      <p role="status" className={status ? "note" : "sr-only"}>{status}</p>
      {failure && <ErrorState message={failure} />}
      {loading && !data && <Loading />}
      {error && <ErrorState message={error} onRetry={reload} />}
      {data && data.length === 0 && <Empty>Encara no has fet cap petició.</Empty>}
      {data && data.length > 0 && (
        <ul className="care-list">
          {data.map((request) => (
            <li key={request.id} className="care-request" data-testid={`care-request-${request.id}`}>
              <p><strong>{request.medication}</strong> · {KINDS[request.kind]} · <span className="note">{formatDateTime(request.created_at)}</span></p>
              {request.note && <p className="note">«{request.note}»</p>}
              <p>Estat: <strong data-testid="care-request-status">{REQUEST_STATUS[request.status]}</strong></p>
              {request.response && <p>Resposta: {request.response}</p>}
              {request.status === "pending" && (
                <Button variant="ghost" disabled={busy}
                  onClick={() => void run(() => write(`${base(relation)}/medication-requests/${encodeURIComponent(request.id)}`,
                    { status: "cancelled", response: "" }), "Petició cancel·lada.")}>
                  Cancel·la la petició
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Contact({ relation, onSaved }: { relation: RelationDetail; onSaved: () => void }) {
  const pro = relation.professional_contact;
  const [value, setValue] = useState<PatientContact>(relation.my_contact ?? { phone: null, email: null, preferred: "chat", notes: "" });
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState("");
  const [failure, setFailure] = useState("");

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setState("");
    setFailure("");
    try {
      await write(`${base(relation)}/contact`, {
        phone: value.phone?.trim() || null, email: value.email?.trim() || null, preferred: value.preferred, notes: value.notes.trim(),
      });
      setState("Contacte desat.");
      onSaved();
    } catch (problem) {
      setFailure(errorMessage(problem));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="care-contact-title" data-testid="care-contact">
      <h3 id="care-contact-title">Contacte</h3>
      {pro ? (
        <dl className="care-facts" data-testid="care-pro-contact">
          {pro.center && <div><dt>Centre</dt><dd>{pro.center}</dd></div>}
          {pro.phone && <div><dt><Phone size={14} aria-hidden="true" /> Telèfon</dt><dd><a href={`tel:${pro.phone.replace(/\s/g, "")}`}>{pro.phone}</a></dd></div>}
          {pro.email && <div><dt><Mail size={14} aria-hidden="true" /> Correu</dt><dd><a href={`mailto:${pro.email}`}>{pro.email}</a></dd></div>}
          {pro.hours && <div><dt>Horari</dt><dd>{pro.hours}</dd></div>}
        </dl>
      ) : <p className="note">El professional encara no ha compartit el seu contacte. Podeu parlar pel xat.</p>}
      <form className="stack" onSubmit={save}>
        <h4>El teu contacte per a {relation.counterpart.username}</h4>
        <p className="note">Només el veu aquest professional, i només mentre la relació estigui activa.</p>
        <label className="field">Preferència
          <select aria-label="Preferència" value={value.preferred} disabled={busy} onChange={(event) => setValue({ ...value, preferred: event.target.value as PatientContact["preferred"] })}>
            {Object.entries(PREFERRED).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <label className="field">Telèfon (opcional)
          <input type="tel" inputMode="tel" maxLength={30} value={value.phone ?? ""} disabled={busy}
            onChange={(event) => setValue({ ...value, phone: event.target.value })} data-testid="care-contact-phone" />
        </label>
        <label className="field">Correu (opcional)
          <input type="email" maxLength={120} value={value.email ?? ""} disabled={busy}
            onChange={(event) => setValue({ ...value, email: event.target.value })} />
        </label>
        <label className="field">Notes (opcional)
          <input maxLength={300} value={value.notes} disabled={busy} onChange={(event) => setValue({ ...value, notes: event.target.value })}
            placeholder="p. ex. millor a la tarda" />
        </label>
        <div className="row"><Button type="submit" variant="secondary" disabled={busy} data-testid="care-contact-save">Desa el contacte</Button></div>
        <p role="status" className={state ? "note" : "sr-only"}>{state}</p>
        {failure && <ErrorState message={failure} />}
      </form>
    </section>
  );
}

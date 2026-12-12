import { FileText, Mail, Phone, Pill, Send, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { api, errorMessage, write } from "../../api";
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
const POLL_MS = 15_000;

const base = (relation: RelationDetail) => `/care/relations/${encodeURIComponent(relation.id)}`;

/** Fitxa d'una relació activa: xat, peticions de medicació, contacte i informes. Sense dades clíniques. */
export default function CareSheet({ id, onClose, onChange }: { id: string; onClose: () => void; onChange: () => void }) {
  const dialog = useDialog<HTMLDivElement>(onClose);
  const { data: relation, error, loading, reload } = useLoad(() => api<RelationDetail>(`/care/relations/${encodeURIComponent(id)}`), [id]);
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
            <Chat relation={relation} />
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

function Chat({ relation }: { relation: RelationDetail }) {
  const [messages, setMessages] = useState<CareMessage[] | null>(null);
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const last = useRef<string | null>(null);
  const list = useRef<HTMLOListElement>(null);

  const merge = useCallback((incoming: CareMessage[]) => {
    if (!incoming.length) return;
    setMessages((current) => {
      const seen = new Set((current ?? []).map(({ id }) => id));
      const next = [...(current ?? []), ...incoming.filter(({ id }) => !seen.has(id))];
      last.current = next[next.length - 1]?.created_at ?? last.current;
      return next;
    });
  }, []);

  const refresh = useCallback(async () => {
    try {
      const after = last.current ? `?after=${encodeURIComponent(last.current)}` : "";
      const incoming = await api<CareMessage[]>(`${base(relation)}/messages${after}`);
      setMessages((current) => current ?? []);
      merge(incoming);
      setError("");
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }, [relation, merge]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);
  useEffect(() => {
    const node = list.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [messages?.length]);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (!body.trim() || busy) return;
    setBusy(true);
    try {
      merge([await write<CareMessage>(`${base(relation)}/messages`, { body: body.trim() }, "POST")]);
      setBody("");
      setError("");
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="care-chat-title" data-testid="care-chat">
      <div className="care-head">
        <h3 id="care-chat-title">Xat directe</h3>
        <Button variant="ghost" onClick={() => void refresh()}>Actualitza</Button>
      </div>
      {messages === null && !error && <Loading />}
      {messages && messages.length === 0 && <Empty>Encara no hi ha missatges.</Empty>}
      {messages && messages.length > 0 && (
        <ol className="care-messages" aria-live="polite" ref={list}>
          {messages.map((message) => (
            <li key={message.id} className={message.mine ? "care-message care-message-mine" : "care-message"}>
              <span className="sr-only">{message.mine ? "Tu" : relation.counterpart.username}: </span>
              <p>{message.body}</p>
              <time className="note" dateTime={message.created_at}>{formatDateTime(message.created_at)}</time>
            </li>
          ))}
        </ol>
      )}
      {error && <ErrorState message={error} onRetry={refresh} />}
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

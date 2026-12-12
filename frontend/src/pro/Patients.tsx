import { BellRing, FileText, Mail, MessageCircle, Phone, Pill, Search, Send, ShieldAlert, ShieldCheck, UserPlus, Users } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ApiError, api, errorMessage, write } from "../api";
import { formatDate, formatDateTime } from "../format";
import { Button, Empty, ErrorState, Loading } from "../ui";
import { useLoad } from "../ui/useLoad";
import type { MedicationRequest, Message, ProContact, ProMe, ProReport, RelationDetail } from "./types";
import "../features/reports/reports.css";
import Avatar from "../features/forum/Avatar";
import AvatarPicker from "../features/forum/AvatarPicker";

const STATUS: Record<RelationDetail["status"], string> = {
  active: "Activa", pending: "Pendent", rejected: "Rebutjada", revoked: "Revocada",
};
const KINDS: Record<MedicationRequest["kind"], string> = {
  renewal: "Renovació", new: "Nova", change: "Canvi", other: "Altres",
};
const REQUEST_STATUS: Record<MedicationRequest["status"], string> = {
  pending: "Pendent", accepted: "Acceptada", rejected: "Rebutjada", needs_visit: "Cal una visita", cancelled: "Cancel·lada pel pacient",
};
const shortDay = new Intl.DateTimeFormat("ca-ES", { day: "numeric", month: "short" });
function shortRange(start: string, end: string) {
  const day = (value: string) => { const [y, m, d] = value.split("-").map(Number); return shortDay.format(new Date(y, m - 1, d)); };
  return `${day(start)} – ${day(end)}`;
}

/** Cada quant es torna a llegir la relació oberta: una revocació o un permís retirat no poden quedar en pantalla. */
const REFRESH_MS = 15_000;

/** «Brot» només en EM: el servidor titula «Informe de brot» només en esclerosi múltiple. */
const reportKind = (report: ProReport) =>
  report.kind === "weekly" ? "Setmanal" : /\bbrot\b/i.test(report.title) ? "Brot" : "Episodi";

const plain = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

const PREFERRED = { chat: "Xat", phone: "Telèfon", email: "Correu" };
const PERMISSIONS = { daily: "Diari", episodes: "Episodis", predictions: "Predicció", costs: "Costos", reports: "Informes" };

function Who({ relation }: { relation: RelationDetail }) {
  return (
    <span className="pro-identity">
      <Avatar username={relation.counterpart.username} avatar={relation.counterpart.avatar} size={36} />
      <strong>{relation.counterpart.username}</strong>
      {relation.counterpart.fictitious && <span className="pro-fictitious">fictici</span>}
      {relation.disease_label && <span className="note">{relation.disease_label}</span>}
    </span>
  );
}

function Invite({ onDone }: { onDone: () => void }) {
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const relation = await write<RelationDetail>("/pro/patients", { patient_username: username.trim() }, "POST");
      setMessage({ ok: true, text: `Sol·licitud enviada a ${relation.counterpart.username}. Ho ha d’acceptar a la seva app.` });
      setUsername("");
      onDone();
    } catch (failure) {
      setMessage({ ok: false, text: errorMessage(failure) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="pro-invite" onSubmit={submit} data-testid="pro-invite">
      <label className="field">Associar un pacient pel seu nom d’usuari
        <input value={username} onChange={(event) => setUsername(event.target.value)} placeholder="p. ex. marina_demo" required />
      </label>
      <Button type="submit" variant="secondary" disabled={busy || !username.trim()}><UserPlus size={18} aria-hidden="true" />Envia la sol·licitud</Button>
      <p role="status" aria-live="polite" className={message?.ok === false ? "pro-error" : "note"}>{message?.text ?? ""}</p>
    </form>
  );
}

/** Xat en directe: interval entre lectures, marge enrere del cursor i mida de pàgina del servidor. */
const LIVE_MS = 1_500;
const LIVE_OVERLAP_MS = 5_000;
const LIVE_PAGE = 200;

type Thread = { path: string; list: Message[] | null; error: string };
const stamp = (value: string) => Date.parse(value) || 0;
const byTime = (a: Message, b: Message) => stamp(a.created_at) - stamp(b.created_at) || a.id.localeCompare(b.id);

/** Uneix per id (sense duplicats) i ordena per data: l'ordre d'arribada no importa. */
function mergeMessages(current: Message[] | null, incoming: Message[]): Message[] {
  if (!current) return [...new Map(incoming.map((item) => [item.id, item])).values()].sort(byTime);
  const known = new Set(current.map(({ id }) => id));
  const fresh = incoming.filter(({ id }) => !known.has(id));
  return fresh.length ? [...current, ...fresh].sort(byTime) : current;
}

/**
 * Xat en directe sense push (mateix contracte que la fitxa del pacient): lectura incremental cada ~1,5 s sense
 * solapar peticions, immediata en tornar el focus o la connexió, aturada en amagar, tancar o perdre l'accés.
 * El cursor només avança amb lectures (mai amb un enviament) i es demana amb marge: duplicats fora per id.
 */
function useLiveMessages(path: string, onLost: () => void) {
  const [thread, setThread] = useState<Thread | null>(null);
  const lost = useRef(onLost);
  const poke = useRef<() => void>(() => undefined);
  useEffect(() => { lost.current = onLost; }, [onLost]);

  useEffect(() => {
    let alive = true;
    let cursor: number | null = null;
    let inFlight: AbortController | null = null;
    let again = false;
    let timer: number | undefined;
    const update = (change: (current: Thread | null) => Thread) =>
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
        const incoming = await api<Message[]>(`${path}${after}`, { signal: controller.signal });
        if (!alive) return;
        const before = cursor;
        for (const item of incoming) cursor = Math.max(cursor ?? 0, stamp(item.created_at));
        more = incoming.length >= LIVE_PAGE && cursor !== before;
        update((current) => ({ path, list: mergeMessages(current?.list ?? null, incoming), error: "" }));
      } catch (failure) {
        if (!alive) return;
        // Sense accés (relació revocada o inexistent): es treu el xat antic i es torna a llegir la relació.
        if (failure instanceof ApiError && [403, 404, 409].includes(failure.status)) {
          alive = false;
          update(() => ({ path, list: null, error: errorMessage(failure) }));
          lost.current();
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
  const add = useCallback((item: Message) => {
    setThread((state) => ({ path, list: mergeMessages(state?.path === path ? state.list : null, [item]), error: "" }));
  }, [path]);
  const fail = useCallback((text: string) => {
    setThread((state) => ({ path, list: state?.path === path ? state.list : null, error: text }));
  }, [path]);
  const retry = useCallback(() => poke.current(), []);
  return { messages: current?.list ?? null, error: current?.error ?? "", add, fail, retry };
}

function Chat({ relation, onLost }: { relation: RelationDetail; onLost: () => void }) {
  const path = `/care/relations/${encodeURIComponent(relation.id)}/messages`;
  const { messages, error, add, fail, retry } = useLiveMessages(path, onLost);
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
      add(await write<Message>(path, { body: text }, "POST"));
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
    <section className="card stack" aria-labelledby="chat-title" data-testid="pro-chat">
      <h3 id="chat-title">Xat directe</h3>
      <p className="note" data-testid="pro-chat-live">S’actualitza automàticament</p>
      {messages === null && !error && <Loading />}
      {messages && messages.length === 0 && <Empty>Encara no hi ha missatges.</Empty>}
      {messages && messages.length > 0 && (
        <ol className="pro-messages" aria-live="polite" ref={list}
          onScroll={(event) => { const node = event.currentTarget; stick.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48; }}>
          {messages.map((message) => (
            <li key={message.id} className={message.mine ? "pro-message pro-message-mine" : "pro-message"}>
              <span className="sr-only">{message.mine ? "Tu" : relation.counterpart.username}: </span>
              <p>{message.body}</p>
              <time className="note" dateTime={message.created_at}>{formatDateTime(message.created_at)}</time>
            </li>
          ))}
        </ol>
      )}
      {error && <ErrorState message={error} onRetry={retry} />}
      <form className="pro-chat-form" onSubmit={send}>
        <label className="sr-only" htmlFor="chat-body">Missatge per a {relation.counterpart.username}</label>
        <textarea id="chat-body" rows={2} maxLength={2000} value={body} onChange={(event) => setBody(event.target.value)}
          placeholder="Escriu un missatge" data-testid="pro-chat-body" />
        <Button type="submit" disabled={busy || !body.trim()} data-testid="pro-chat-send"><Send size={18} aria-hidden="true" />Envia</Button>
      </form>
    </section>
  );
}

function Requests({ relation, onChange }: { relation: RelationDetail; onChange: () => void }) {
  const { data, error, loading, reload } = useLoad(() => api<MedicationRequest[]>(`/care/relations/${relation.id}/medication-requests`), [relation.id]);
  const [drafts, setDrafts] = useState<Record<string, { status: string; response: string }>>({});
  const [failure, setFailure] = useState<string | null>(null);

  async function answer(request: MedicationRequest) {
    const draft = drafts[request.id];
    if (!draft?.status) return;
    try {
      await write(`/care/relations/${relation.id}/medication-requests/${request.id}`, { status: draft.status, response: draft.response ?? "" });
      setFailure(null);
      await reload();
      onChange();
    } catch (problem) {
      setFailure(errorMessage(problem));
    }
  }

  return (
    <section className="card stack" aria-labelledby="requests-title" data-testid="pro-requests">
      <h3 id="requests-title"><Pill size={18} aria-hidden="true" /> Peticions de medicació</h3>
      <p className="note">Són sol·licituds administratives del pacient. L’app no recomana ni prescriu medicació.</p>
      {loading && !data && <Loading />}
      {error && <ErrorState message={error} onRetry={reload} />}
      {failure && <ErrorState message={failure} />}
      {data && data.length === 0 && <Empty>No hi ha peticions.</Empty>}
      {data && data.length > 0 && (
        <ul className="pro-list">
          {data.map((request) => (
            <li key={request.id} className="pro-request" data-testid={`pro-request-${request.id}`}>
              <p><strong>{request.medication}</strong> · {KINDS[request.kind]} · <span className="note">{formatDateTime(request.created_at)}</span></p>
              {request.note && <p className="note">«{request.note}»</p>}
              <p>Estat: <strong>{REQUEST_STATUS[request.status]}</strong>{request.response ? ` · ${request.response}` : ""}</p>
              {request.status === "pending" && (
                <div className="pro-answer">
                  <label className="field">Resposta
                    <select value={drafts[request.id]?.status ?? ""} aria-label={`Resposta a ${request.medication}`}
                      onChange={(event) => setDrafts({ ...drafts, [request.id]: { response: drafts[request.id]?.response ?? "", status: event.target.value } })}>
                      <option value="">Tria…</option>
                      <option value="accepted">Acceptada</option>
                      <option value="needs_visit">Cal una visita</option>
                      <option value="rejected">Rebutjada</option>
                    </select>
                  </label>
                  <label className="field">Comentari (opcional)
                    <input maxLength={1000} value={drafts[request.id]?.response ?? ""}
                      onChange={(event) => setDrafts({ ...drafts, [request.id]: { status: drafts[request.id]?.status ?? "", response: event.target.value } })} />
                  </label>
                  <Button variant="secondary" disabled={!drafts[request.id]?.status} onClick={() => void answer(request)}>Respon</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const NOT_SHARED: Record<string, string> = {
  reports_not_shared: "El pacient no ha autoritzat compartir els informes amb tu. Ho pot activar a la seva app (Perfil → Professionals associats → «Informes»).",
  health_consent_revoked: "El pacient ha retirat el permís de dades de salut: els informes no es poden veure.",
  relation_inactive: "La relació no està activa.",
};

function Reports({ relation, onChange }: { relation: RelationDetail; onChange: () => void }) {
  const shared = relation.reports.shared;
  const { data, error, loading, reload } = useLoad(
    () => (shared ? api<{ reports: ProReport[]; unread: number }>(`/pro/patients/${relation.id}/reports`) : Promise.resolve(null)),
    [relation.id, shared],
  );
  const base = `/api/v1/pro/patients/${relation.id}/reports`;

  function opened() {
    // El PDF s'obre en una pestanya nova i el servidor el marca com a llegit; es refresca la llista.
    window.setTimeout(() => { void reload(); onChange(); }, 800);
  }

  return (
    <section className="card stack" aria-labelledby="reports-title" data-testid="pro-reports">
      <h3 id="reports-title"><FileText size={18} aria-hidden="true" /> Informes
        {data && data.unread > 0 && <span className="report-unread" data-testid="pro-reports-unread">{data.unread} per llegir</span>}
      </h3>
      {!shared ? (
        <p className="reports-sharing" data-testid="pro-reports-locked"><ShieldAlert size={18} aria-hidden="true" />{NOT_SHARED[relation.reports.reason ?? "reports_not_shared"]}</p>
      ) : (
        <>
          <p className="reports-sharing on"><ShieldCheck size={18} aria-hidden="true" />El pacient comparteix els seus informes setmanals i d’episodi amb tu.</p>
          {loading && !data && <Loading />}
          {error && <ErrorState message={error} onRetry={reload} />}
          {data && data.reports.length === 0 && <Empty>Encara no hi ha informes.</Empty>}
          {data && data.reports.length > 0 && (
            <ul className="reports">
              {data.reports.map((report) => (
                <li key={report.id}>
                  <a className={`report report-${report.kind}`} href={`${base}/${report.id}/pdf`} target="_blank" rel="noopener"
                    onClick={opened} data-testid={`pro-report-${report.kind}-${report.period_end}`}>
                    <FileText size={22} aria-hidden="true" />
                    <span className="report-body">
                      <span className="report-title">
                        <span className={`report-kind report-kind-${report.kind}`}>{reportKind(report)}</span>
                        <span title={`${formatDate(report.period_start)} – ${formatDate(report.period_end)}`}>{shortRange(report.period_start, report.period_end)}</span>
                      </span>
                      {report.highlight && <span className="note">{report.highlight}</span>}
                    </span>
                    {report.read_at
                      ? <span className="note" data-testid="pro-report-read">Llegit</span>
                      : <span className="report-unread" data-testid="pro-report-unread">Pendent de llegir</span>}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

function Detail({ id, onChange, onGone }: { id: string; onChange: () => void; onGone: () => void }) {
  const { data: relation, error, loading, reload } = useLoad(() => api<RelationDetail>(`/pro/patients/${id}`), [id]);
  // Si el pacient la rebutja o la revoca, la fitxa deixa d'existir (404): es tanca i es refresca la llista.
  useEffect(() => { if (error) onChange(); }, [error, onChange]);
  const [confirm, setConfirm] = useState(false);
  // La relació pot canviar des de l'app del pacient (revocació, permisos): es refresca periòdicament i en tornar a la pestanya.
  const signature = relation ? JSON.stringify([relation.status, relation.permissions, relation.reports.shared, relation.disease ?? null]) : null;
  const seen = useRef<string | null>(null);
  useEffect(() => {
    const again = () => { if (document.visibilityState === "visible") void reload(); };
    const timer = window.setInterval(again, REFRESH_MS);
    document.addEventListener("visibilitychange", again);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", again); };
  }, [reload]);
  useEffect(() => {
    if (signature && seen.current && seen.current !== signature) onChange();
    seen.current = signature;
  }, [signature, onChange]);
  const lost = useCallback(() => { void reload(); }, [reload]);
  const [failure, setFailure] = useState<string | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { title.current?.focus(); }, [id]);

  async function act(action: "accept" | "reject" | "revoke") {
    try {
      await write(`/care/relations/${id}`, { action });
      setConfirm(false);
      setFailure(null);
      if (action !== "accept") {
        onGone();
        return;
      }
      await reload();
      onChange();
    } catch (problem) {
      setFailure(errorMessage(problem));
    }
  }

  if (loading && !relation) return <Loading />;
  if (error || !relation) return <ErrorState message={error ?? "No s’ha trobat el pacient."} onRetry={reload} />;
  const contact = relation.patient_contact;
  return (
    <div className="stack" data-testid="pro-detail">
      <header className="pro-detail-head">
        <h2 ref={title} tabIndex={-1}><Who relation={relation} /></h2>
        <span className={`pro-status pro-status-${relation.status}`}>{STATUS[relation.status]}</span>
      </header>
      {failure && <ErrorState message={failure} />}
      {relation.status === "pending" && (
        <section className="card stack">
          {relation.can_answer ? (
            <>
              <p>Aquest pacient et demana que el segueixis. En acceptar s’obren el xat, les peticions i el contacte. No es comparteix cap dada clínica.</p>
              <div className="row">
                <Button onClick={() => void act("accept")} data-testid="pro-accept">Accepta</Button>
                <Button variant="ghost" onClick={() => void act("reject")}>Rebutja</Button>
              </div>
            </>
          ) : <p>Esperant que el pacient accepti la sol·licitud a la seva app.</p>}
        </section>
      )}
      {relation.status === "active" && (
        <div className="pro-detail-grid">
          <Chat key={relation.id} relation={relation} onLost={lost} />
          <div className="stack">
            <section className="card stack" aria-labelledby="contact-title" data-testid="pro-contact">
              <h3 id="contact-title">Contacte del pacient</h3>
              {contact ? (
                <dl className="pro-facts">
                  <div><dt>Preferència</dt><dd>{PREFERRED[contact.preferred]}</dd></div>
                  {contact.phone && <div><dt><Phone size={14} aria-hidden="true" /> Telèfon</dt><dd><a href={`tel:${contact.phone.replace(/\s/g, "")}`}>{contact.phone}</a></dd></div>}
                  {contact.email && <div><dt><Mail size={14} aria-hidden="true" /> Correu</dt><dd><a href={`mailto:${contact.email}`}>{contact.email}</a></dd></div>}
                  {contact.notes && <div><dt>Notes</dt><dd>{contact.notes}</dd></div>}
                </dl>
              ) : <p className="note">El pacient encara no ha compartit cap contacte. Podeu fer servir el xat.</p>}
            </section>
            <Requests relation={relation} onChange={() => { void reload(); onChange(); }} />
            <Reports relation={relation} onChange={() => { void reload(); onChange(); }} />
            <section className="card stack" aria-labelledby="perms-title">
              <h3 id="perms-title"><ShieldCheck size={18} aria-hidden="true" /> Permisos del pacient</h3>
              <ul className="pro-perms">
                {Object.entries(PERMISSIONS).map(([key, label]) => (
                  <li key={key}>{label}: {relation.permissions[key as keyof typeof PERMISSIONS] ? "autoritzat" : "no autoritzat"}</li>
                ))}
              </ul>
              <p className="note">De moment aquesta web no mostra dades clíniques, encara que el pacient les autoritzi.</p>
            </section>
          </div>
        </div>
      )}
      {(relation.status === "active" || relation.status === "pending") && (
        confirm ? (
          <div className="row">
            <Button variant="danger" onClick={() => void act("revoke")} data-testid="pro-revoke-confirm">Confirma la finalització</Button>
            <Button variant="ghost" onClick={() => setConfirm(false)}>Cancel·la</Button>
          </div>
        ) : <Button variant="ghost" onClick={() => setConfirm(true)}>Finalitza la relació</Button>
      )}
    </div>
  );
}

function MyContact({ me, onMe }: { me: ProMe; onMe: (me: ProMe) => void }) {
  const [value, setValue] = useState<ProContact>(me.contact ?? { center: "", phone: null, email: null, hours: "" });
  const [state, setState] = useState<string>("");
  async function save(event: FormEvent) {
    event.preventDefault();
    try {
      onMe(await write<ProMe>("/pro/me/contact", { ...value, phone: value.phone || null, email: value.email || null }));
      setState("Contacte desat.");
    } catch (failure) {
      setState(errorMessage(failure));
    }
  }
  return (
    <details className="card">
      <summary>El meu perfil i contacte per als pacients</summary>
      <div style={{ marginTop: ".75rem" }}><AvatarPicker account={me} onSaved={(next) => onMe({ ...me, avatar: next.avatar })} /></div>
      <form className="stack" onSubmit={save} style={{ marginTop: ".75rem" }}>
        <label className="field">Centre<input value={value.center} maxLength={120} onChange={(event) => setValue({ ...value, center: event.target.value })} /></label>
        <label className="field">Telèfon<input value={value.phone ?? ""} maxLength={30} onChange={(event) => setValue({ ...value, phone: event.target.value })} /></label>
        <label className="field">Correu<input type="email" value={value.email ?? ""} maxLength={120} onChange={(event) => setValue({ ...value, email: event.target.value })} /></label>
        <label className="field">Horari<input value={value.hours} maxLength={200} onChange={(event) => setValue({ ...value, hours: event.target.value })} /></label>
        <Button type="submit" variant="secondary">Desa</Button>
        <p role="status" className="note">{state}</p>
      </form>
    </details>
  );
}

function Overview({ items, onOpen }: { items: RelationDetail[]; onOpen: (id: string) => void }) {
  const active = items.filter((item) => item.status === "active");
  const pending = items.filter((item) => item.status === "pending" && item.can_answer);
  const messages = active.reduce((sum, item) => sum + item.unread, 0);
  const reports = active.reduce((sum, item) => sum + (item.reports.unread ?? 0), 0);
  const requests = active.reduce((sum, item) => sum + item.open_medication_requests, 0);
  const priority = active
    .map((item) => ({ item, score: (item.reports.unread ?? 0) * 2 + item.unread * 3 + item.open_medication_requests * 3 }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score);
  const tiles = [
    { label: "Pacients actius", value: active.length, Icon: Users },
    { label: "Missatges nous", value: messages, Icon: MessageCircle },
    { label: "Informes per llegir", value: reports, Icon: FileText },
    { label: "Peticions de medicació", value: requests, Icon: Pill },
  ];
  return (
    <div className="stack pro-overview" data-testid="pro-overview">
      <div className="pro-hero">
        <h2>Resum del dia</h2>
        <p>Tria un pacient per veure el xat, les peticions, el contacte i els informes que t’ha compartit.</p>
      </div>
      <ul className="pro-kpis">
        {tiles.map(({ label, value, Icon }) => (
          <li key={label} className={value > 0 && label !== "Pacients actius" ? "pro-kpi pro-kpi-hot" : "pro-kpi"}>
            <span className="pro-kpi-icon"><Icon size={20} aria-hidden="true" /></span>
            <strong>{value}</strong><span>{label}</span>
          </li>
        ))}
      </ul>
      <section className="card stack" aria-labelledby="pro-priority-title">
        <h3 id="pro-priority-title"><BellRing size={18} aria-hidden="true" /> Per revisar</h3>
        {pending.length > 0 && <p className="note">{pending.length === 1 ? "1 pacient et demana" : `${pending.length} pacients et demanen`} seguiment.</p>}
        {priority.length === 0 ? <Empty>Ho tens tot al dia.</Empty> : (
          <ul className="pro-priority">
            {priority.slice(0, 8).map(({ item }) => (
              <li key={item.id}>
                <button type="button" className="pro-priority-item" onClick={() => onOpen(item.id)}>
                  <Who relation={item} />
                  <span className="pro-priority-why">
                    {item.unread > 0 && <span>{item.unread === 1 ? "1 missatge" : `${item.unread} missatges`}</span>}
                    {(item.reports.unread ?? 0) > 0 && <span>{item.reports.unread === 1 ? "1 informe" : `${item.reports.unread} informes`}</span>}
                    {item.open_medication_requests > 0 && <span>{item.open_medication_requests === 1 ? "1 petició" : `${item.open_medication_requests} peticions`}</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export default function Patients({ me, onMe }: { me: ProMe; onMe: (me: ProMe) => void }) {
  const verified = me.badge === "verified_professional";
  const { data, error, loading, reload } = useLoad(
    () => (verified ? api<RelationDetail[]>("/pro/patients") : Promise.resolve([] as RelationDetail[])), [verified],
  );
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const refreshList = useCallback(() => { void reload(); }, [reload]);
  useEffect(() => {
    if (!verified) return;
    const again = () => { if (document.visibilityState === "visible") void reload(); };
    const timer = window.setInterval(again, REFRESH_MS * 2);
    document.addEventListener("visibilitychange", again);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", again); };
  }, [verified, reload]);
  // La fitxa oberta d'una relació que ja no hi és (rebutjada o revocada pel pacient) es tanca.
  useEffect(() => {
    if (selected && data && !data.some((item) => item.id === selected && (item.status === "active" || item.status === "pending"))) {
      setSelected(null);
    }
  }, [data, selected]);

  if (!verified) {
    return (
      <section className="card stack" data-testid="pro-unverified">
        <h2>Compte pendent de verificació</h2>
        <p>Estat: <strong>{me.verification === "rejected" ? "rebutjat" : "pendent"}</strong>. Fins que no es verifiqui, pots llegir el fòrum però no pots associar pacients ni publicar a «Informació de professionals».</p>
      </section>
    );
  }

  const visible = (data ?? []).filter((item) => plain(`${item.counterpart.username} ${item.disease_label ?? ""}`).includes(plain(query.trim())));
  // Les relacions rebutjades o revocades no es mostren (l'API tampoc les retorna).
  const groups: [string, RelationDetail[]][] = [
    ["Actius", visible.filter((item) => item.status === "active")],
    ["Pendents", visible.filter((item) => item.status === "pending")],
  ];
  return (
    <div className="pro-patients">
      <aside className="stack pro-sidebar" aria-label="Pacients associats">
        <h1>Pacients</h1>
        <Invite onDone={() => void reload()} />
        {loading && !data && <Loading />}
        {error && <ErrorState message={error} onRetry={reload} />}
        {data && data.length === 0 && <Empty>Encara no tens pacients associats.</Empty>}
        {data && data.length > 4 && (
          <label className="pro-search">
            <Search size={18} aria-hidden="true" />
            <input type="search" value={query} placeholder="Cerca per nom o malaltia" aria-label="Cerca per nom o malaltia"
              onChange={(event) => setQuery(event.target.value)} data-testid="pro-search" />
          </label>
        )}
        {groups.filter(([, items]) => items.length > 0).map(([label, items]) => (
          <section key={label} aria-label={label}>
            <h2 className="pro-group">{label}</h2>
            <ul className="pro-list">
              {items.map((item) => (
                <li key={item.id}>
                  <button type="button" className={selected === item.id ? "pro-item pro-item-on" : "pro-item"}
                    aria-current={selected === item.id ? "true" : undefined} data-testid={`pro-patient-${item.counterpart.username}`}
                    onClick={() => setSelected(item.id)}>
                    <Who relation={item} />
                    <span className="pro-item-meta">
                      {item.status === "pending" && (item.can_answer ? "Et demana seguiment" : "Esperant resposta")}
                      {item.unread > 0 && <span className="pro-count" aria-label={`${item.unread} missatges nous`}>{item.unread}</span>}
                      {(item.reports.unread ?? 0) > 0 && <span className="pro-count pro-count-report" aria-label={`${item.reports.unread} informes per llegir`}><FileText size={12} aria-hidden="true" />{item.reports.unread}</span>}
                      {item.open_medication_requests > 0 && <span className="pro-count pro-count-pill" aria-label={`${item.open_medication_requests} peticions pendents`}><Pill size={12} aria-hidden="true" />{item.open_medication_requests}</span>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
        <MyContact me={me} onMe={onMe} />
      </aside>
      <section className="pro-detail" aria-label="Fitxa del pacient">
        {selected ? <Detail key={selected} id={selected} onChange={refreshList}
          onGone={() => { setSelected(null); void reload(); }} />
          : <Overview items={data ?? []} onOpen={setSelected} />}
      </section>
    </div>
  );
}

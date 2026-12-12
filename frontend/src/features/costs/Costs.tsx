import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { api } from "../../api";
import { centsToInput, formatCents, formatDate, formatDays, formatMonth, parseEuros } from "./money";
import {
  AID_STATUS_LABELS, AID_TYPE_LABELS, CATEGORY_LABELS, EXPENSE_STATUS_LABELS,
} from "./types";
import type {
  Aid, AidInput, AidStatus, AidType, Category, CostSummary, Expense, ExpenseInput, ExpenseStatus,
  Payment, PaymentInput,
} from "./types";
import "./Costs.css";

type Tab = "expenses" | "aids" | "payments";
type Editing = { kind: Tab; id: string | null } | null;
type Data = { expenses: Expense[]; aids: Aid[]; payments: Payment[]; summary: CostSummary };

const PATHS: Record<Tab, string> = { expenses: "/expenses", aids: "/aids", payments: "/payments" };
/** Igual que `MIN_DATE` de `backend/costs/model.py`. */
const MIN_CUTOFF = "2000-01-01";

function message(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "No s’ha pogut completar l’acció.";
}

function send<T>(path: string, method: string, body?: unknown, idempotencyKey?: string): Promise<T> {
  const options: RequestInit = body === undefined ? { method } : { method, body: JSON.stringify(body) };
  if (idempotencyKey) options.headers = { "Idempotency-Key": idempotencyKey };
  return api<T>(path, options);
}

/** Clau opaca per a una alta lògica de cobrament (UUID v4, 36 caràcters ASCII). */
function newIdempotencyKey(): string {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === "function") return cryptoApi.randomUUID();
  const bytes = new Uint8Array(16);
  cryptoApi.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function aidName(aid: Aid | undefined): string {
  if (!aid) return "Ajuda eliminada";
  return aid.description || `${AID_TYPE_LABELS[aid.type]} (${formatDate(aid.applied_on)})`;
}

function expenseName(expense: Expense | undefined): string {
  if (!expense) return "Despesa eliminada";
  return `${expense.description || CATEGORY_LABELS[expense.category]} · ${formatCents(expense.amount_cents)}`;
}

export default function Costs() {
  const [data, setData] = useState<Data | null>(null);
  const [today, setToday] = useState<string>("");
  const [asOf, setAsOf] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [tab, setTab] = useState<Tab>("expenses");
  const [editing, setEditing] = useState<Editing>(null);
  const [notice, setNotice] = useState("");
  // Només s'aplica la resposta de la darrera càrrega: si es canvia la data de
  // referència abans que acabi l'anterior, una resposta endarrerida no pot
  // sobreescriure el resum del tall triat després.
  const latestLoad = useRef(0);
  // Tall vigent llegit en el moment de recarregar. Una mutació que acaba després
  // que l'usuari hagi canviat la data ha de recarregar el tall triat ara, no el
  // que hi havia quan va començar (closure obsoleta).
  const asOfRef = useRef("");
  const changeAsOf = useCallback((value: string) => {
    asOfRef.current = value;
    setAsOf(value);
  }, []);

  const load = useCallback(async (cutoff: string) => {
    const ticket = ++latestLoad.current;
    setLoading(true);
    setLoadError("");
    try {
      const query = cutoff ? `?as_of=${encodeURIComponent(cutoff)}` : "";
      const [expenses, aids, payments, summary] = await Promise.all([
        api<Expense[]>("/expenses"),
        api<Aid[]>("/aids"),
        api<Payment[]>("/payments"),
        api<CostSummary>(`/costs/summary${query}`),
      ]);
      if (ticket !== latestLoad.current) return;
      setData({ expenses, aids, payments, summary });
      if (!cutoff) setToday(summary.as_of);
    } catch (error) {
      if (ticket !== latestLoad.current) return;
      setLoadError(message(error));
    } finally {
      if (ticket === latestLoad.current) setLoading(false);
    }
  }, []);

  useEffect(() => { void load(asOf); }, [load, asOf]);

  const save = useCallback(async (kind: Tab, id: string | null, body: unknown, idempotencyKey?: string) => {
    const path = id ? `${PATHS[kind]}/${id}` : PATHS[kind];
    await send(path, id ? "PUT" : "POST", body, id ? undefined : idempotencyKey);
    setEditing(null);
    setNotice(id ? "Canvis desats." : "Registre afegit.");
    await load(asOfRef.current);
  }, [load]);

  const remove = useCallback(async (kind: Tab, id: string) => {
    await send(`${PATHS[kind]}/${id}`, "DELETE");
    setNotice("Registre eliminat.");
    await load(asOfRef.current);
  }, [load]);

  const maxDate = today || undefined;

  if (!data) {
    return (
      <section className="costs" aria-labelledby="costs-title">
        <h1 id="costs-title" className="costs-title">Cost ocult</h1>
        {loading && <p className="costs-status" role="status">Carregant els costos…</p>}
        {loadError && (
          <div className="costs-alert" role="alert">
            <p>{loadError}</p>
            <button type="button" className="costs-button" data-testid="costs-retry" onClick={() => void load(asOf)}>
              Torna-ho a provar
            </button>
          </div>
        )}
      </section>
    );
  }

  const { expenses, aids, payments, summary } = data;

  return (
    <section className="costs" aria-labelledby="costs-title">
      <header className="costs-header">
        <h1 id="costs-title" className="costs-title">Cost ocult</h1>
        <p className="costs-intro">
          El que pagues de la teva butxaca mentre esperes una ajuda. Les dades són privades i els imports, en euros.
        </p>
      </header>

      {loadError && (
        <div className="costs-alert" role="alert">
          <p>{loadError}</p>
          <button type="button" className="costs-button" data-testid="costs-retry" onClick={() => void load(asOf)}>
            Torna-ho a provar
          </button>
        </div>
      )}
      <p className="costs-status" role="status" aria-live="polite">{loading ? "Actualitzant…" : notice}</p>

      <SummaryView summary={summary} aids={aids} today={today} asOf={asOf} loading={loading} onAsOf={changeAsOf} />

      <nav className="costs-tabs" aria-label="Registres de costos">
        {([["expenses", "Despeses"], ["aids", "Ajudes"], ["payments", "Cobraments"]] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className="costs-tab"
            aria-pressed={tab === key}
            onClick={() => { setTab(key); setEditing(null); setNotice(""); }}
          >
            {label}
          </button>
        ))}
      </nav>

      {tab === "expenses" && (
        <RecordList
          title="Despeses"
          empty="Encara no has registrat cap despesa."
          addLabel="Afegeix una despesa"
          editing={editing?.kind === "expenses" ? editing : null}
          onAdd={() => setEditing({ kind: "expenses", id: null })}
          form={(id) => (
            <ExpenseForm
              initial={expenses.find((row) => row.id === id)}
              aids={aids}
              maxDate={maxDate}
              onCancel={() => setEditing(null)}
              onSubmit={(body) => save("expenses", id, body)}
            />
          )}
          items={expenses.map((row) => ({
            id: row.id,
            title: row.description || CATEGORY_LABELS[row.category],
            amount: formatCents(row.amount_cents),
            lines: [
              `${CATEGORY_LABELS[row.category]} · ${EXPENSE_STATUS_LABELS[row.status]} · ${formatDate(row.date)}`,
              row.aid_ids.length
                ? `Esperant: ${row.aid_ids.map((aidId) => aidName(aids.find((a) => a.id === aidId))).join(", ")}`
                : "Sense ajuda vinculada",
            ],
            muted: row.status === "planned",
          }))}
          onEdit={(id) => setEditing({ kind: "expenses", id })}
          onDelete={(id) => remove("expenses", id)}
        />
      )}

      {tab === "aids" && (
        <RecordList
          title="Ajudes sol·licitades"
          empty="Encara no has registrat cap ajuda."
          addLabel="Afegeix una ajuda"
          editing={editing?.kind === "aids" ? editing : null}
          onAdd={() => setEditing({ kind: "aids", id: null })}
          form={(id) => (
            <AidForm
              initial={aids.find((row) => row.id === id)}
              maxDate={maxDate}
              onCancel={() => setEditing(null)}
              onSubmit={(body) => save("aids", id, body)}
            />
          )}
          items={aids.map((row) => ({
            id: row.id,
            title: aidName(row),
            amount: row.expected_cents != null ? `Previst ${formatCents(row.expected_cents)}` : "",
            lines: [
              `${AID_TYPE_LABELS[row.type]} · ${AID_STATUS_LABELS[row.status]}`,
              `Sol·licitada ${formatDate(row.applied_on)}${row.resolved_on ? ` · Resolta ${formatDate(row.resolved_on)}` : ""}`,
            ],
            muted: row.status === "denied" || row.status === "withdrawn",
          }))}
          onEdit={(id) => setEditing({ kind: "aids", id })}
          onDelete={(id) => remove("aids", id)}
        />
      )}

      {tab === "payments" && (
        <RecordList
          title="Cobraments rebuts"
          empty="Encara no has registrat cap cobrament."
          addLabel="Afegeix un cobrament"
          editing={editing?.kind === "payments" ? editing : null}
          onAdd={() => setEditing({ kind: "payments", id: null })}
          form={(id) => (
            <PaymentForm
              initial={payments.find((row) => row.id === id)}
              expenses={expenses}
              aids={aids}
              maxDate={maxDate}
              onCancel={() => setEditing(null)}
              onSubmit={(body, idempotencyKey) => save("payments", id, body, idempotencyKey)}
            />
          )}
          items={payments.map((row) => ({
            id: row.id,
            title: row.expense_id ? "Reemborsament" : "Cobrament sense despesa assignada",
            amount: formatCents(row.amount_cents),
            lines: [
              formatDate(row.date),
              row.expense_id ? `Despesa: ${expenseName(expenses.find((e) => e.id === row.expense_id))}` : "",
              row.aid_id ? `Ajuda: ${aidName(aids.find((a) => a.id === row.aid_id))}` : "Sense ajuda (p. ex. mútua)",
            ].filter(Boolean),
            muted: false,
          }))}
          onEdit={(id) => setEditing({ kind: "payments", id })}
          onDelete={(id) => remove("payments", id)}
        />
      )}
    </section>
  );
}

/* ------------------------------------------------------------------------ */

function SummaryView({ summary, aids, today, asOf, loading, onAsOf }: {
  summary: CostSummary; aids: Aid[]; today: string; asOf: string; loading: boolean; onAsOf: (value: string) => void;
}) {
  const categories = Object.entries(summary.by_category).sort((a, b) => b[1] - a[1]);
  const months = Object.entries(summary.by_month).sort((a, b) => a[0].localeCompare(b[0]));
  const maxCategory = Math.max(1, ...categories.map(([, value]) => value));
  const maxMonth = Math.max(1, ...months.map(([, value]) => value));
  // El rètol descriu les dades mostrades (`summary.as_of`), no el selector: si la
  // càrrega del tall triat falla, el panell continua mostrant el resum anterior.
  const historical = today !== "" && summary.as_of !== today;
  const selectedHistorical = asOf !== "" && asOf !== today;
  const stale = !loading && summary.as_of !== (asOf || today);

  return (
    <div className="costs-summary">
      <div className="costs-cutoff">
        <label className="costs-field">
          <span>Data de referència</span>
          <input aria-label="Data de referència"
            type="date"
            value={asOf || today}
            min={MIN_CUTOFF}
            max={today || undefined}
            onChange={(event) => {
              const value = event.target.value;
              // Buit, avui o una data fora de rang (escrita a mà malgrat `min`/`max`) tornen a
              // avui: l'API la rebutjaria amb 422 i el reintent no se'n sortiria.
              onAsOf(value && today && value >= MIN_CUTOFF && value < today ? value : "");
            }}
          />
        </label>
        {selectedHistorical && (
          <button type="button" className="costs-button costs-button-secondary" onClick={() => onAsOf("")}>Torna a avui</button>
        )}
      </div>
      {historical && (
        <p className="costs-note">Vista històrica a {formatDate(summary.as_of)}: només compten despeses i cobraments fins a aquesta data.</p>
      )}
      {stale && (
        <p className="costs-note" data-testid="costs-stale">
          Les xifres corresponen al {formatDate(summary.as_of)}, no a la data de referència triada.
        </p>
      )}

      <div className="costs-hero">
        <p className="costs-hero-label">
          {historical ? `Cost ocult en espera a ${formatDate(summary.as_of)}` : "Cost ocult en espera ara"}
        </p>
        <p className="costs-hero-value" data-testid="costs-waiting-current">{formatCents(summary.waiting.current_net_cents)}</p>
        <p className="costs-note">
          De {formatCents(summary.waiting.gross_cents)} pagats mentre esperes ajudes. Cada despesa compta una sola vegada, encara que
          esperi més d’una ajuda.
        </p>
      </div>

      <dl className="costs-cards">
        <Card label="Cost històric fins al tall de cada espera" value={summary.waiting.historical_net_cents} />
        <Card label="Despesa pagada total" value={summary.gross_cents} />
        <Card label="Reemborsat" value={summary.reimbursements_cents} />
        <Card label="Cost net total" value={summary.net_cents} testId="costs-net-total" />
        <Card label="Ajudes cobrades sense despesa assignada" value={summary.unallocated_aid_cents} />
      </dl>

      <div className="costs-breakdowns">
        <Breakdown title="Per categoria" empty="Sense despeses pagades.">
          {categories.map(([key, value]) => (
            <Bar key={key} label={CATEGORY_LABELS[key as Category] ?? key} value={value} max={maxCategory} />
          ))}
        </Breakdown>
        <Breakdown title="Per mes" empty="Sense despeses pagades.">
          {months.map(([key, value]) => <Bar key={key} label={formatMonth(key)} value={value} max={maxMonth} />)}
        </Breakdown>
      </div>

      <h2 className="costs-subtitle">Esperes per ajuda</h2>
      {summary.by_aid.length === 0 ? (
        <p className="costs-empty">No hi ha cap ajuda sol·licitada fins a aquesta data.</p>
      ) : (
        <ul className="costs-aids">
          {summary.by_aid.map((row) => {
            const aid = aids.find((item) => item.id === row.aid_id);
            return (
              <li key={row.aid_id} className="costs-aid">
                <p className="costs-aid-title">
                  {aidName(aid)}
                  {aid && <span className="costs-badge">{AID_STATUS_LABELS[aid.status]}</span>}
                </p>
                <dl className="costs-aid-grid">
                  <dt>Dies d’espera comptats</dt><dd>{formatDays(row.elapsed_days)} (fins a {formatDate(row.cutoff)})</dd>
                  <dt>Fins a la resolució</dt><dd>{row.days_to_resolution == null ? "Sense resoldre" : formatDays(row.days_to_resolution)}</dd>
                  <dt>Fins al primer cobrament</dt>
                  <dd>{row.first_payment_on ? `${formatDays(row.days_to_first_payment)} (${formatDate(row.first_payment_on)})` : "Encara sense cobrar"}</dd>
                  <dt>Pagat durant l’espera</dt><dd>{formatCents(row.gross_cents)}</dd>
                  <dt>Cost al tall</dt><dd>{formatCents(row.historical_net_cents)}</dd>
                  <dt>Cost actual</dt><dd>{formatCents(row.current_net_cents)}</dd>
                </dl>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function Card({ label, value, testId }: { label: string; value: number; testId?: string }) {
  return (
    <div className="costs-card">
      <dt>{label}</dt>
      <dd data-testid={testId}>{formatCents(value)}</dd>
    </div>
  );
}

function Breakdown({ title, empty, children }: { title: string; empty: string; children: ReactNode[] }) {
  return (
    <div className="costs-breakdown">
      <h2 className="costs-subtitle">{title}</h2>
      {children.length === 0 ? <p className="costs-empty">{empty}</p> : <ul className="costs-bars">{children}</ul>}
    </div>
  );
}

function Bar({ label, value, max }: { label: string; value: number; max: number }) {
  const width = `${Math.max(4, Math.round((value / max) * 100))}%`;
  return (
    <li className="costs-bar">
      <span className="costs-bar-label">{label}</span>
      <span className="costs-bar-value">{formatCents(value)}</span>
      <span className="costs-bar-track" aria-hidden="true"><span className="costs-bar-fill" style={{ width }} /></span>
    </li>
  );
}

/* ------------------------------------------------------------------------ */

type Item = { id: string; title: string; amount: string; lines: string[]; muted: boolean };

function RecordList({ title, empty, addLabel, items, editing, onAdd, onEdit, onDelete, form }: {
  title: string; empty: string; addLabel: string; items: Item[]; editing: Editing;
  onAdd: () => void; onEdit: (id: string) => void; onDelete: (id: string) => Promise<void>;
  form: (id: string | null) => ReactNode;
}) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function confirmDelete(id: string) {
    setBusy(true);
    setError("");
    try {
      await onDelete(id);
      setConfirming(null);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="costs-records" aria-label={title}>
      <div className="costs-records-head">
        <h2 className="costs-subtitle">{title}</h2>
        {!(editing && editing.id === null) && (
          <button type="button" className="costs-button" onClick={onAdd}>{addLabel}</button>
        )}
      </div>
      {error && <p className="costs-alert" role="alert">{error}</p>}
      {editing && editing.id === null && form(null)}
      {items.length === 0 ? (
        <p className="costs-empty">{empty}</p>
      ) : (
        <ul className="costs-list">
          {items.map((item) => (
            <li key={item.id} className={item.muted ? "costs-item costs-item-muted" : "costs-item"}>
              {editing && editing.id === item.id ? form(item.id) : (
                <>
                  <div className="costs-item-main">
                    <p className="costs-item-title">{item.title}</p>
                    {item.amount && <p className="costs-item-amount">{item.amount}</p>}
                  </div>
                  {item.lines.map((line) => <p key={line} className="costs-item-line">{line}</p>)}
                  <div className="costs-actions">
                    {confirming === item.id ? (
                      <>
                        <button type="button" className="costs-button costs-button-danger" disabled={busy}
                          onClick={() => void confirmDelete(item.id)}>
                          Confirma l’eliminació
                        </button>
                        <button type="button" className="costs-button costs-button-secondary" disabled={busy}
                          onClick={() => setConfirming(null)}>
                          Cancel·la
                        </button>
                      </>
                    ) : (
                      <>
                        <button type="button" className="costs-button costs-button-secondary" onClick={() => onEdit(item.id)}>
                          Edita
                        </button>
                        <button type="button" className="costs-button costs-button-secondary"
                          onClick={() => { setError(""); setConfirming(item.id); }}>
                          Elimina
                        </button>
                      </>
                    )}
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------------ */

function useSubmit<T>(onSubmit: (body: T) => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Guarda síncrona: dos «submit» seguits (doble clic, Intro) arriben abans que
  // `busy` desactivi el botó; només el primer envia.
  const inFlight = useRef(false);
  async function run(build: () => T | string) {
    if (inFlight.current) return;
    setError("");
    const body = build();
    if (typeof body === "string") {
      setError(body);
      return;
    }
    inFlight.current = true;
    setBusy(true);
    try {
      await onSubmit(body);
    } catch (err) {
      setError(message(err));
      setBusy(false);
    } finally {
      inFlight.current = false;
    }
  }
  return { busy, error, run };
}

function FormShell({ title, busy, error, onCancel, onSubmit, children }: {
  title: string; busy: boolean; error: string; onCancel: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void; children: ReactNode;
}) {
  return (
    <form className="costs-form" onSubmit={onSubmit} noValidate aria-label={title}>
      <p className="costs-form-title">{title}</p>
      {children}
      {error && <p className="costs-alert" role="alert">{error}</p>}
      <div className="costs-actions">
        <button type="submit" className="costs-button" disabled={busy}>{busy ? "Desant…" : "Desa"}</button>
        <button type="button" className="costs-button costs-button-secondary" onClick={onCancel} disabled={busy}>Cancel·la</button>
      </div>
    </form>
  );
}

function ExpenseForm({ initial, aids, maxDate, onCancel, onSubmit }: {
  initial?: Expense; aids: Aid[]; maxDate?: string; onCancel: () => void; onSubmit: (body: ExpenseInput) => Promise<void>;
}) {
  const [date, setDate] = useState(initial?.date ?? maxDate ?? "");
  const [category, setCategory] = useState<Category>(initial?.category ?? "therapy");
  const [amount, setAmount] = useState(centsToInput(initial?.amount_cents));
  const [status, setStatus] = useState<ExpenseStatus>(initial?.status ?? "paid");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [aidIds, setAidIds] = useState<string[]>(initial?.aid_ids ?? []);
  const { busy, error, run } = useSubmit(onSubmit);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(() => {
      const cents = parseEuros(amount);
      if (!date) return "Indica la data de la despesa.";
      if (!cents) return "Indica un import vàlid, per exemple 125,50.";
      if (status === "paid" && maxDate && date > maxDate) return "Una despesa pagada no pot tenir una data futura.";
      return { date, category, amount_cents: cents, status, description: description.trim(), aid_ids: aidIds };
    });
  }

  return (
    <FormShell title={initial ? "Edita la despesa" : "Nova despesa"} busy={busy} error={error} onCancel={onCancel} onSubmit={submit}>
      <label className="costs-field"><span>Import (€)</span>
        <input aria-label="Import (€)" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="125,50" required />
      </label>
      <label className="costs-field"><span>Data</span>
        <input aria-label="Data" type="date" value={date} max={status === "paid" ? maxDate : undefined} onChange={(e) => setDate(e.target.value)} required />
      </label>
      <label className="costs-field"><span>Categoria</span>
        <select aria-label="Categoria" value={category} onChange={(e) => setCategory(e.target.value as Category)}>
          {Object.entries(CATEGORY_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <label className="costs-field"><span>Estat</span>
        <select aria-label="Estat" value={status} onChange={(e) => setStatus(e.target.value as ExpenseStatus)}>
          <option value="paid">Pagada</option>
          <option value="planned">Prevista (no compta als totals)</option>
        </select>
      </label>
      <label className="costs-field"><span>Descripció (opcional)</span>
        <input aria-label="Descripció (opcional)" value={description} maxLength={200} onChange={(e) => setDescription(e.target.value)} />
      </label>
      <fieldset className="costs-fieldset">
        <legend>Ajudes que estàs esperant per a aquesta despesa</legend>
        {aids.length === 0 ? <p className="costs-note">Encara no has registrat cap ajuda.</p> : aids.map((aid) => (
          <label key={aid.id} className="costs-check">
            <input
              type="checkbox"
              checked={aidIds.includes(aid.id)}
              onChange={(e) => setAidIds(e.target.checked ? [...aidIds, aid.id] : aidIds.filter((id) => id !== aid.id))}
            />
            <span>{aidName(aid)} · {AID_STATUS_LABELS[aid.status]}</span>
          </label>
        ))}
        <p className="costs-note">Només compta si la despesa és posterior a la sol·licitud i anterior al final de l’espera.</p>
      </fieldset>
    </FormShell>
  );
}

function AidForm({ initial, maxDate, onCancel, onSubmit }: {
  initial?: Aid; maxDate?: string; onCancel: () => void; onSubmit: (body: AidInput) => Promise<void>;
}) {
  const [type, setType] = useState<AidType>(initial?.type ?? "disability");
  const [appliedOn, setAppliedOn] = useState(initial?.applied_on ?? maxDate ?? "");
  const [status, setStatus] = useState<AidStatus>(initial?.status ?? "pending");
  const [resolvedOn, setResolvedOn] = useState(initial?.resolved_on ?? "");
  const [expected, setExpected] = useState(centsToInput(initial?.expected_cents));
  const [description, setDescription] = useState(initial?.description ?? "");
  const { busy, error, run } = useSubmit(onSubmit);
  const resolved = status !== "pending";

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(() => {
      if (!appliedOn) return "Indica la data de sol·licitud.";
      if (resolved && !resolvedOn) return "Indica la data de resolució.";
      if (resolved && resolvedOn < appliedOn) return "La data de resolució no pot ser anterior a la sol·licitud.";
      let expectedCents: number | null = null;
      if (expected.trim()) {
        expectedCents = parseEuros(expected);
        if (expectedCents == null) return "Indica un import previst vàlid, per exemple 300,00.";
      }
      return {
        type, applied_on: appliedOn, status, resolved_on: resolved ? resolvedOn : null,
        expected_cents: expectedCents, description: description.trim(),
      };
    });
  }

  return (
    <FormShell title={initial ? "Edita l’ajuda" : "Nova ajuda"} busy={busy} error={error} onCancel={onCancel} onSubmit={submit}>
      <label className="costs-field"><span>Tipus</span>
        <select aria-label="Tipus" value={type} onChange={(e) => setType(e.target.value as AidType)}>
          {Object.entries(AID_TYPE_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <label className="costs-field"><span>Data de sol·licitud</span>
        <input aria-label="Data de sol·licitud" type="date" value={appliedOn} max={maxDate} onChange={(e) => setAppliedOn(e.target.value)} required />
      </label>
      <label className="costs-field"><span>Estat</span>
        <select aria-label="Estat" value={status} onChange={(e) => setStatus(e.target.value as AidStatus)}>
          {Object.entries(AID_STATUS_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      {resolved && (
        <label className="costs-field"><span>Data de resolució</span>
          <input aria-label="Data de resolució" type="date" value={resolvedOn} min={appliedOn || undefined} max={maxDate} onChange={(e) => setResolvedOn(e.target.value)} required />
        </label>
      )}
      <p className="costs-note">La resolució i el primer cobrament es compten per separat: l’espera econòmica acaba amb el primer cobrament.</p>
      <label className="costs-field"><span>Import previst (€, opcional)</span>
        <input aria-label="Import previst (€, opcional)" inputMode="decimal" autoComplete="off" value={expected} onChange={(e) => setExpected(e.target.value)} placeholder="300,00" />
      </label>
      <label className="costs-field"><span>Descripció (opcional)</span>
        <input aria-label="Descripció (opcional)" value={description} maxLength={200} onChange={(e) => setDescription(e.target.value)} />
      </label>
    </FormShell>
  );
}

function PaymentForm({ initial, expenses, aids, maxDate, onCancel, onSubmit }: {
  initial?: Payment; expenses: Expense[]; aids: Aid[]; maxDate?: string; onCancel: () => void;
  onSubmit: (body: PaymentInput, idempotencyKey?: string) => Promise<void>;
}) {
  const [date, setDate] = useState(initial?.date ?? maxDate ?? "");
  const [amount, setAmount] = useState(centsToInput(initial?.amount_cents));
  const [expenseId, setExpenseId] = useState(initial?.expense_id ?? "");
  const [aidId, setAidId] = useState(initial?.aid_id ?? "");
  // Operació d'alta en curs: la clau es conserva si un envoi falla i es torna a
  // enviar amb els mateixos quatre camps (el servidor retorna el cobrament
  // original en lloc de duplicar-lo). Dades diferents = alta nova = clau nova.
  // Es descarta en completar-la o cancel·lar-la. Les edicions (PUT) no en fan servir.
  const operation = useRef<{ signature: string; key: string } | null>(null);
  const { busy, error, run } = useSubmit<PaymentInput>(async (body) => {
    if (initial) {
      await onSubmit(body);
      return;
    }
    const signature = JSON.stringify([body.date, body.amount_cents, body.expense_id, body.aid_id]);
    let current = operation.current;
    if (!current || current.signature !== signature) {
      current = { signature, key: newIdempotencyKey() };
      operation.current = current;
    }
    await onSubmit(body, current.key);
    operation.current = null;
  });
  function cancel() {
    operation.current = null;
    onCancel();
  }
  const paidExpenses = useMemo(() => expenses.filter((row) => row.status === "paid"), [expenses]);
  const approvedAids = useMemo(() => aids.filter((row) => row.status === "approved"), [aids]);
  const selectedExpense = paidExpenses.find((row) => row.id === expenseId);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(() => {
      const cents = parseEuros(amount);
      if (!date) return "Indica la data del cobrament.";
      if (maxDate && date > maxDate) return "Només es poden registrar cobraments efectius, no futurs.";
      if (!cents) return "Indica un import vàlid, per exemple 100,00.";
      if (!expenseId && !aidId) return "Vincula el cobrament a una despesa, a una ajuda o a totes dues.";
      if (selectedExpense && aidId && !selectedExpense.aid_ids.includes(aidId)) {
        return "Vincula primer la despesa amb aquesta ajuda.";
      }
      return { date, amount_cents: cents, expense_id: expenseId || null, aid_id: aidId || null };
    });
  }

  return (
    <FormShell title={initial ? "Edita el cobrament" : "Nou cobrament"} busy={busy} error={error} onCancel={cancel} onSubmit={submit}>
      <p className="costs-note">Registra només diners rebuts realment. Pot ser parcial.</p>
      <label className="costs-field"><span>Import rebut (€)</span>
        <input aria-label="Import rebut (€)" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="100,00" required />
      </label>
      <label className="costs-field"><span>Data del cobrament</span>
        <input aria-label="Data del cobrament" type="date" value={date} max={maxDate} onChange={(e) => setDate(e.target.value)} required />
      </label>
      <label className="costs-field"><span>Despesa que reemborsa</span>
        <select aria-label="Despesa que reemborsa" value={expenseId} onChange={(e) => setExpenseId(e.target.value)}>
          <option value="">Cap (cobrament sense despesa assignada)</option>
          {paidExpenses.map((row) => <option key={row.id} value={row.id}>{expenseName(row)} · {formatDate(row.date)}</option>)}
        </select>
      </label>
      <label className="costs-field"><span>Ajuda que el paga</span>
        <select aria-label="Ajuda que el paga" value={aidId} onChange={(e) => setAidId(e.target.value)}>
          <option value="">Cap (p. ex. mútua o assegurança)</option>
          {approvedAids.map((row) => <option key={row.id} value={row.id}>{aidName(row)}</option>)}
        </select>
      </label>
      {approvedAids.length === 0 && (
        <p className="costs-note">Per vincular-lo a una ajuda, primer marca-la com a aprovada amb la seva data de resolució.</p>
      )}
    </FormShell>
  );
}

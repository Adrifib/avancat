import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useBack } from "../../ui/useBack";
import type { FormEvent, ReactNode } from "react";
import { api } from "../../api";
import { centsToInput, formatCents, formatDate, formatDays, formatMonth, parseEuros } from "./money";
import {
  AID_STATUS_LABELS, AID_TYPE_LABELS, CARE_TASK_LABELS, CATEGORY_LABELS, EXPENSE_STATUS_LABELS,
  INCOME_PERSON_LABELS, INCOME_REASON_LABELS,
} from "./types";
import type {
  Aid, AidInput, AidStatus, AidType, CareLog, CareLogInput, CareTask, Category, CostSummary, Expense, ExpenseInput,
  ExpenseStatus, FileKind, IncomeLoss, IncomeLossInput, IncomePerson, IncomeReason, Payment, PaymentInput,
} from "./types";
import { AidTimeline, ProcedureGuide, WaitStatus, nextAction } from "./Procedures";
import { fileToBase64, fileUrl, isPdf } from "./receipt";
import "./Costs.css";

type Tab = "expenses" | "aids" | "care" | "income" | "payments";
type Editing = { kind: Tab; id: string | null } | null;
type Data = {
  expenses: Expense[]; aids: Aid[]; payments: Payment[]; careLogs: CareLog[]; incomeLosses: IncomeLoss[];
  summary: CostSummary;
};
/** Canvi del tiquet demanat des del formulari de despesa. */
type ReceiptChange = { kind: "keep" } | { kind: "set"; file: File } | { kind: "remove" };

const PATHS: Record<Tab, string> = {
  expenses: "/expenses", aids: "/aids", care: "/care-logs", income: "/income-losses", payments: "/payments",
};
const TABS: [Tab, string][] = [
  ["expenses", "Despeses"], ["aids", "Ajudes"], ["care", "Cures"], ["income", "Ingressos"], ["payments", "Cobraments"],
];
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

function expenseTitle(expense: Expense): string {
  return expense.title || expense.description || CATEGORY_LABELS[expense.category];
}

function expenseName(expense: Expense | undefined): string {
  if (!expense) return "Despesa eliminada";
  return `${expenseTitle(expense)} · ${formatCents(expense.amount_cents)}`;
}

function formatHours(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${rest} min`;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

function csvCell(value: string | number | null | undefined): string {
  let text = value == null ? "" : String(value);
  // Un text que comença per =, +, - o @ s'obriria com a fórmula a Excel: es neutralitza.
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[";\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function euros(cents: number | null | undefined): string {
  return cents == null ? "" : (cents / 100).toFixed(2).replace(".", ",");
}

/** Resum descarregable (CSV amb `;`, s'obre bé amb Excel en català) per portar a serveis socials. */
function downloadCsv(data: Data) {
  const { summary, aids } = data;
  const lines: (string | number | null)[][] = [
    ["Cost ocult · resum a", summary.as_of],
    [],
    ["Indicador", "Euros"],
    ["Cost en espera (despesa neta mentre s’espera)", euros(summary.waiting.current_net_cents)],
    ["Ingressos perduts durant l’espera", euros(summary.income_loss.waiting_cents)],
    [`Hores de cura durant l’espera (${(summary.care.waiting_minutes / 60).toFixed(1).replace(".", ",")} h)`, euros(summary.care.waiting_value_cents)],
    ["Càrrega total estimada durant l’espera", euros(summary.burden.waiting_cents)],
    ["Despesa pagada total", euros(summary.gross_cents)],
    ["Reemborsat", euros(summary.reimbursements_cents)],
    [],
    ["Tràmit", "Sol·licitud", "Valoració", "Resolució", "PIA", "Estat", "Resultat", "Dies d’espera", "Termini de referència", "Dies fora de termini"],
    ...aids.map((aid) => {
      const row = summary.by_aid.find((item) => item.aid_id === aid.id);
      return [AID_TYPE_LABELS[aid.type], aid.applied_on, aid.assessed_on, aid.resolved_on, aid.pia_on,
        AID_STATUS_LABELS[aid.status], aid.outcome, row ? row.days_to_resolution ?? row.elapsed_days : null,
        row?.legal_days ?? null, row?.overdue_days ?? null];
    }),
    [],
    ["Despesa", "Data", "Categoria", "Euros", "Estat", "Tiquet", "Descripció"],
    ...data.expenses.map((row) => [expenseTitle(row), row.date, CATEGORY_LABELS[row.category], euros(row.amount_cents),
      EXPENSE_STATUS_LABELS[row.status], row.has_receipt ? "Sí" : "No", row.title ? row.description : ""]),
    [],
    ["Cura", "Data", "Minuts", "Qui cuida", "Descripció"],
    ...data.careLogs.map((row) => [CARE_TASK_LABELS[row.task], row.date, row.minutes, row.carer, row.description]),
    [],
    ["Ingrés perdut", "Data", "Euros", "Persona", "Justificant", "Descripció"],
    ...data.incomeLosses.map((row) => [INCOME_REASON_LABELS[row.reason], row.date, euros(row.amount_cents),
      INCOME_PERSON_LABELS[row.person], row.has_document ? "Sí" : "No", row.description]),
  ];
  const text = "\ufeff" + lines.map((line) => line.map(csvCell).join(";")).join("\r\n");
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `cost-ocult-${summary.as_of}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function Costs() {
  const [data, setData] = useState<Data | null>(null);
  const [today, setToday] = useState<string>("");
  const [asOf, setAsOf] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [tab, setTab] = useState<Tab>("expenses");
  const [editing, setEditing] = useState<Editing>(null);
  useBack(() => setEditing(null), editing !== null);
  const [notice, setNotice] = useState("");
  // Comptador de recàrregues: invalida la imatge del tiquet en pantalla quan canvia.
  const [version, setVersion] = useState(0);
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
      const [expenses, aids, payments, careLogs, incomeLosses, summary] = await Promise.all([
        api<Expense[]>("/expenses"),
        api<Aid[]>("/aids"),
        api<Payment[]>("/payments"),
        api<CareLog[]>("/care-logs"),
        api<IncomeLoss[]>("/income-losses"),
        api<CostSummary>(`/costs/summary${query}`),
      ]);
      if (ticket !== latestLoad.current) return;
      setData({ expenses, aids, payments, careLogs, incomeLosses, summary });
      setVersion((value) => value + 1);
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

  const saveWithFile = useCallback(async (kind: "expenses" | "income", id: string | null, body: unknown,
    file: ReceiptChange) => {
    // El fitxer es prepara abans de desar: si no es pot llegir, no es crea res.
    const encoded = file.kind === "set" ? await fileToBase64(file.file) : null;
    const saved = await send<{ id: string }>(id ? `${PATHS[kind]}/${id}` : PATHS[kind], id ? "PUT" : "POST", body);
    setEditing(null);
    const filePath = `${PATHS[kind]}/${saved.id}/${kind === "expenses" ? "receipt" : "document"}`;
    const label = kind === "expenses" ? "el tiquet" : "el justificant";
    let text = id ? "Canvis desats." : "Registre afegit.";
    try {
      if (encoded) await send(filePath, "PUT", { data: encoded });
      if (file.kind === "remove") await send(filePath, "DELETE");
    } catch (error) {
      text = `El registre s’ha desat, però ${label} no: ${message(error)}`;
    }
    setNotice(text);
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

  const { expenses, aids, payments, careLogs, incomeLosses, summary } = data;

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

      <SummaryView summary={summary} aids={aids} today={today} asOf={asOf} loading={loading} onAsOf={changeAsOf}
        onExport={() => downloadCsv(data)} />

      <nav className="costs-tabs" aria-label="Registres de costos">
        {TABS.map(([key, label]) => (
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
              onSubmit={(body, receipt) => saveWithFile("expenses", id, body, receipt)}
            />
          )}
          items={expenses.map((row) => ({
            id: row.id,
            title: expenseTitle(row),
            amount: formatCents(row.amount_cents),
            lines: [
              row.title && row.description ? row.description : "",
              `${CATEGORY_LABELS[row.category]} · ${EXPENSE_STATUS_LABELS[row.status]} · ${formatDate(row.date)}`,
              row.aid_ids.length
                ? `Esperant: ${row.aid_ids.map((aidId) => aidName(aids.find((a) => a.id === aidId))).join(", ")}`
                : "Sense ajuda vinculada",
            ].filter(Boolean),
            extra: row.has_receipt ? (
              <FileLink path={`/expenses/${row.id}/receipt`} kind={row.receipt_kind} version={version}
                label="Veure el tiquet" alt={`Tiquet de ${expenseTitle(row)}`} testId="costs-receipt-link" />
            ) : null,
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
              `${AID_TYPE_LABELS[row.type]} · ${AID_STATUS_LABELS[row.status]}${row.outcome ? ` · ${row.outcome}` : ""}`,
              [
                `Sol·licitada ${formatDate(row.applied_on)}`,
                row.assessed_on ? `Valorada ${formatDate(row.assessed_on)}` : "",
                row.resolved_on ? `Resolta ${formatDate(row.resolved_on)}` : "",
                row.pia_on ? `PIA ${formatDate(row.pia_on)}` : "",
              ].filter(Boolean).join(" · "),
            ],
            muted: row.status === "denied" || row.status === "withdrawn",
          }))}
          onEdit={(id) => setEditing({ kind: "aids", id })}
          onDelete={(id) => remove("aids", id)}
        />
      )}

      {tab === "care" && (
        <RecordList
          title="Hores de cura"
          intro="El temps que familiars o amics dediquen a cuidar-te sense cobrar. També és un cost, encara que no surti del compte."
          empty="Encara no has registrat cap hora de cura."
          addLabel="Afegeix hores de cura"
          editing={editing?.kind === "care" ? editing : null}
          onAdd={() => setEditing({ kind: "care", id: null })}
          form={(id) => (
            <CareForm
              initial={careLogs.find((row) => row.id === id)}
              maxDate={maxDate}
              onCancel={() => setEditing(null)}
              onSubmit={(body) => save("care", id, body)}
            />
          )}
          items={careLogs.map((row) => ({
            id: row.id,
            title: CARE_TASK_LABELS[row.task],
            amount: formatHours(row.minutes),
            lines: [[row.carer, formatDate(row.date)].filter(Boolean).join(" · "), row.description].filter(Boolean),
            muted: false,
          }))}
          onEdit={(id) => setEditing({ kind: "care", id })}
          onDelete={(id) => remove("care", id)}
        />
      )}

      {tab === "income" && (
        <RecordList
          title="Ingressos perduts"
          intro="Diners que deixes de cobrar per la malaltia: baixes, reducció de jornada o feina perduda, teva o de qui et cuida."
          empty="Encara no has registrat cap ingrés perdut."
          addLabel="Afegeix un ingrés perdut"
          editing={editing?.kind === "income" ? editing : null}
          onAdd={() => setEditing({ kind: "income", id: null })}
          form={(id) => (
            <IncomeForm
              initial={incomeLosses.find((row) => row.id === id)}
              maxDate={maxDate}
              onCancel={() => setEditing(null)}
              onSubmit={(body, file) => saveWithFile("income", id, body, file)}
            />
          )}
          items={incomeLosses.map((row) => ({
            id: row.id,
            title: INCOME_REASON_LABELS[row.reason],
            amount: formatCents(row.amount_cents),
            lines: [
              `${INCOME_PERSON_LABELS[row.person]} · ${formatDate(row.date)}`, row.description,
              row.has_document ? "" : "Sense justificant",
            ].filter(Boolean),
            extra: row.has_document ? (
              <FileLink path={`/income-losses/${row.id}/document`} kind={row.document_kind} version={version}
                label="Veure el justificant" alt={`Justificant: ${INCOME_REASON_LABELS[row.reason]}`} testId="costs-income-doc-link" />
            ) : null,
            muted: false,
          }))}
          onEdit={(id) => setEditing({ kind: "income", id })}
          onDelete={(id) => remove("income", id)}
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

function SummaryView({ summary, aids, today, asOf, loading, onAsOf, onExport }: {
  summary: CostSummary; aids: Aid[]; today: string; asOf: string; loading: boolean; onAsOf: (value: string) => void;
  onExport: () => void;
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

      <section className="costs-burden" aria-labelledby="costs-burden-title" data-testid="costs-burden">
        <h2 id="costs-burden-title" className="costs-subtitle">El que assumiu durant l’espera</h2>
        <p className="costs-note">No són només diners pagats: també compten els ingressos perduts i les hores de cura de la família.</p>
        <ul className="costs-burden-parts">
          <li><span>Despesa neta</span><strong>{formatCents(summary.waiting.current_net_cents)}</strong></li>
          <li><span>Ingressos perduts</span><strong>{formatCents(summary.income_loss.waiting_cents)}</strong></li>
          <li>
            <span>Cures ({formatHours(summary.care.waiting_minutes)})</span>
            <strong>{formatCents(summary.care.waiting_value_cents)}</strong>
          </li>
        </ul>
        <p className="costs-burden-total">
          <span>Càrrega total estimada</span>
          <strong data-testid="costs-burden-total">{formatCents(summary.burden.waiting_cents)}</strong>
        </p>
        <p className="costs-note">
          Les hores de cura es valoren a {formatCents(summary.care.hour_value_cents)}/h, el salari mínim per hora del treball
          a la llar (2026): és una estimació prudent del que costaria pagar-les.
        </p>
      </section>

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

      <h2 className="costs-subtitle">Els teus tràmits</h2>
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
                {aid && <AidTimeline aid={aid} row={row} />}
                <WaitStatus row={row} />
                {aid && <p className="costs-next" data-testid="costs-next-action"><strong>Què pots fer ara: </strong>{nextAction(aid, row)}</p>}
                <dl className="costs-aid-grid">
                  <dt>Dies d’espera comptats</dt><dd>{formatDays(row.elapsed_days)} (fins a {formatDate(row.cutoff)})</dd>
                  <dt>Fins a la resolució</dt><dd>{row.days_to_resolution == null ? "Sense resoldre" : formatDays(row.days_to_resolution)}</dd>
                  <dt>Fins al primer cobrament</dt>
                  <dd>{row.first_payment_on ? `${formatDays(row.days_to_first_payment)} (${formatDate(row.first_payment_on)})` : "Encara sense cobrar"}</dd>
                  <dt>Pagat durant l’espera</dt><dd>{formatCents(row.gross_cents)}</dd>
                  <dt>Cost al tall</dt><dd>{formatCents(row.historical_net_cents)}</dd>
                  <dt>Cost actual</dt><dd>{formatCents(row.current_net_cents)}</dd>
                  {row.income_loss_cents > 0 && <><dt>Ingressos perduts</dt><dd>{formatCents(row.income_loss_cents)}</dd></>}
                  {row.care_minutes > 0 && <><dt>Hores de cura</dt><dd>{formatHours(row.care_minutes)}</dd></>}
                </dl>
              </li>
            );
          })}
        </ul>
      )}

      <ProcedureGuide />

      <div className="costs-export">
        <button type="button" className="costs-button costs-button-secondary" data-testid="costs-export" onClick={onExport}>
          Descarrega el resum (CSV)
        </button>
        <p className="costs-note">Per portar-lo a la treballadora social, a l’associació o adjuntar-lo a una reclamació.</p>
      </div>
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

type Item = { id: string; title: string; amount: string; lines: string[]; muted: boolean; extra?: ReactNode };

function RecordList({ title, intro, empty, addLabel, items, editing, onAdd, onEdit, onDelete, form }: {
  title: string; intro?: string; empty: string; addLabel: string; items: Item[]; editing: Editing;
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
      {intro && <p className="costs-note">{intro}</p>}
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
                  {item.extra}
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

function FileLink({ path, kind, version, label, alt, testId }: {
  path: string; kind: FileKind | null; version: number; label: string; alt: string; testId?: string;
}) {
  const src = fileUrl(path, String(version));
  return (
    <a className="costs-receipt" href={src} target="_blank" rel="noopener" data-testid={testId}>
      {kind === "pdf"
        ? <span className="costs-receipt-pdf" aria-hidden="true">PDF</span>
        : <img src={src} alt={alt} loading="lazy" />}
      <span>{label}</span>
    </a>
  );
}

/** Camp per triar un fitxer (imatge o PDF) del dispositiu. Sense càmera: a l’app no funciona. */
function AttachmentField({ label, stored, change, onChange }: {
  label: string; stored: ReactNode | null; change: ReceiptChange; onChange: (change: ReceiptChange) => void;
}) {
  const [preview, setPreview] = useState<{ url: string; pdf: boolean; name: string } | null>(null);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);
  const showStored = stored && change.kind === "keep";
  const has = Boolean(showStored || preview);
  return (
    <div className="costs-field costs-receipt-field">
      <span>{label}</span>
      {preview && (preview.pdf
        ? <p className="costs-receipt"><span className="costs-receipt-pdf" aria-hidden="true">PDF</span><span>{preview.name}</span></p>
        : <img className="costs-receipt-preview" src={preview.url} alt="Fitxer seleccionat" />)}
      {showStored}
      <div className="costs-actions">
        <label className="costs-button costs-button-secondary costs-file">
          {has ? "Canvia el fitxer" : "Tria un fitxer"}
          <input type="file" accept="image/*,application/pdf" aria-label={label} data-testid="costs-file-input"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              onChange({ kind: "set", file });
              setPreview({ url: URL.createObjectURL(file), pdf: isPdf(file), name: file.name });
            }} />
        </label>
        {has && (
          <button type="button" className="costs-button costs-button-secondary"
            onClick={() => { setPreview(null); onChange(stored ? { kind: "remove" } : { kind: "keep" }); }}>
            Treu el fitxer
          </button>
        )}
      </div>
      <p className="costs-note">Imatge (es fa més petita abans d’enviar-la) o PDF de fins a 5 MB. Només el veus tu.</p>
    </div>
  );
}

function ExpenseForm({ initial, aids, maxDate, onCancel, onSubmit }: {
  initial?: Expense; aids: Aid[]; maxDate?: string; onCancel: () => void;
  onSubmit: (body: ExpenseInput, receipt: ReceiptChange) => Promise<void>;
}) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [receipt, setReceipt] = useState<ReceiptChange>({ kind: "keep" });
  const [date, setDate] = useState(initial?.date ?? maxDate ?? "");
  const [category, setCategory] = useState<Category>(initial?.category ?? "therapy");
  const [amount, setAmount] = useState(centsToInput(initial?.amount_cents));
  const [status, setStatus] = useState<ExpenseStatus>(initial?.status ?? "paid");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [aidIds, setAidIds] = useState<string[]>(initial?.aid_ids ?? []);
  const { busy, error, run } = useSubmit<ExpenseInput>((body) => onSubmit(body, receipt));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(() => {
      const cents = parseEuros(amount);
      if (!date) return "Indica la data de la despesa.";
      if (!cents) return "Indica un import vàlid, per exemple 125,50.";
      if (status === "paid" && maxDate && date > maxDate) return "Una despesa pagada no pot tenir una data futura.";
      return {
        date, category, amount_cents: cents, status, title: title.trim(), description: description.trim(), aid_ids: aidIds,
      };
    });
  }


  return (
    <FormShell title={initial ? "Edita la despesa" : "Nova despesa"} busy={busy} error={error} onCancel={onCancel} onSubmit={submit}>
      <label className="costs-field"><span>Nom</span>
        <input aria-label="Nom" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} placeholder="p. ex. Fisioteràpia, taxi a l’hospital" />
      </label>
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
        <textarea aria-label="Descripció (opcional)" rows={2} value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} />
      </label>
      <AttachmentField
        label="Tiquet o factura (opcional)"
        stored={initial?.has_receipt ? (
          <FileLink path={`/expenses/${initial.id}/receipt`} kind={initial.receipt_kind} version={0}
            label="Veure el tiquet desat" alt="Tiquet desat" />
        ) : null}
        change={receipt}
        onChange={setReceipt}
      />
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
  const [assessedOn, setAssessedOn] = useState(initial?.assessed_on ?? "");
  const [piaOn, setPiaOn] = useState(initial?.pia_on ?? "");
  const [outcome, setOutcome] = useState(initial?.outcome ?? "");
  const { busy, error, run } = useSubmit(onSubmit);
  const resolved = status !== "pending";
  const withAssessment = type === "disability" || type === "dependence";
  const withPia = type === "dependence" && status === "approved";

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
      if (withAssessment && assessedOn && assessedOn < appliedOn) return "La valoració no pot ser anterior a la sol·licitud.";
      if (withPia && piaOn && resolvedOn && piaOn < resolvedOn) return "El PIA no pot ser anterior a la resolució.";
      return {
        type, applied_on: appliedOn, status, resolved_on: resolved ? resolvedOn : null,
        assessed_on: withAssessment && assessedOn ? assessedOn : null, pia_on: withPia && piaOn ? piaOn : null,
        outcome: resolved ? outcome.trim() : "", expected_cents: expectedCents, description: description.trim(),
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
      {withAssessment && (
        <label className="costs-field"><span>{type === "dependence" ? "Data de la visita de valoració (opcional)" : "Data de la valoració al CAD (opcional)"}</span>
          <input aria-label="Data de valoració" type="date" value={assessedOn} min={appliedOn || undefined} max={maxDate} onChange={(e) => setAssessedOn(e.target.value)} />
        </label>
      )}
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
      {resolved && (
        <label className="costs-field"><span>Resultat (opcional)</span>
          <input aria-label="Resultat" value={outcome} maxLength={40} onChange={(e) => setOutcome(e.target.value)}
            placeholder={type === "dependence" ? "p. ex. Grau II" : type === "disability" ? "p. ex. 45 %" : "p. ex. Concedit"} />
        </label>
      )}
      {withPia && (
        <label className="costs-field"><span>Data del PIA (opcional)</span>
          <input aria-label="Data del PIA" type="date" value={piaOn} min={resolvedOn || undefined} max={maxDate} onChange={(e) => setPiaOn(e.target.value)} />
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

function CareForm({ initial, maxDate, onCancel, onSubmit }: {
  initial?: CareLog; maxDate?: string; onCancel: () => void; onSubmit: (body: CareLogInput) => Promise<void>;
}) {
  const [date, setDate] = useState(initial?.date ?? maxDate ?? "");
  const [hours, setHours] = useState(initial ? String(Math.floor(initial.minutes / 60)) : "");
  const [minutes, setMinutes] = useState(initial ? String(initial.minutes % 60) : "");
  const [carer, setCarer] = useState(initial?.carer ?? "");
  const [task, setTask] = useState<CareTask>(initial?.task ?? "accompany");
  const [description, setDescription] = useState(initial?.description ?? "");
  const { busy, error, run } = useSubmit(onSubmit);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(() => {
      const h = hours.trim() ? Number(hours) : 0;
      const m = minutes.trim() ? Number(minutes) : 0;
      if (!date) return "Indica el dia.";
      if (maxDate && date > maxDate) return "Només es poden registrar cures ja fetes.";
      if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || m < 0 || m > 59) return "Indica hores i minuts enters.";
      const total = h * 60 + m;
      if (total <= 0 || total > 1440) return "Indica un temps entre 1 minut i 24 hores.";
      return { date, minutes: total, carer: carer.trim(), task, description: description.trim() };
    });
  }

  return (
    <FormShell title={initial ? "Edita les hores de cura" : "Noves hores de cura"} busy={busy} error={error} onCancel={onCancel} onSubmit={submit}>
      <div className="costs-row">
        <label className="costs-field"><span>Hores</span>
          <input aria-label="Hores" inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value)} placeholder="2" />
        </label>
        <label className="costs-field"><span>Minuts</span>
          <input aria-label="Minuts" inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} placeholder="30" />
        </label>
      </div>
      <label className="costs-field"><span>Dia</span>
        <input aria-label="Dia" type="date" value={date} max={maxDate} onChange={(e) => setDate(e.target.value)} required />
      </label>
      <label className="costs-field"><span>Qui t’ha cuidat</span>
        <input aria-label="Qui t’ha cuidat" value={carer} maxLength={60} onChange={(e) => setCarer(e.target.value)} placeholder="p. ex. Parella, mare, un amic" />
      </label>
      <label className="costs-field"><span>Tipus de cura</span>
        <select aria-label="Tipus de cura" value={task} onChange={(e) => setTask(e.target.value as CareTask)}>
          {Object.entries(CARE_TASK_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <label className="costs-field"><span>Descripció (opcional)</span>
        <input aria-label="Descripció (opcional)" value={description} maxLength={200} onChange={(e) => setDescription(e.target.value)} />
      </label>
    </FormShell>
  );
}

function IncomeForm({ initial, maxDate, onCancel, onSubmit }: {
  initial?: IncomeLoss; maxDate?: string; onCancel: () => void;
  onSubmit: (body: IncomeLossInput, file: ReceiptChange) => Promise<void>;
}) {
  const [proof, setProof] = useState<ReceiptChange>({ kind: "keep" });
  const [date, setDate] = useState(initial?.date ?? maxDate ?? "");
  const [amount, setAmount] = useState(centsToInput(initial?.amount_cents));
  const [reason, setReason] = useState<IncomeReason>(initial?.reason ?? "sick_leave");
  const [person, setPerson] = useState<IncomePerson>(initial?.person ?? "patient");
  const [description, setDescription] = useState(initial?.description ?? "");
  const { busy, error, run } = useSubmit<IncomeLossInput>((body) => onSubmit(body, proof));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(() => {
      const cents = parseEuros(amount);
      if (!date) return "Indica la data.";
      if (maxDate && date > maxDate) return "Només es poden registrar ingressos ja perduts.";
      if (!cents) return "Indica un import vàlid, per exemple 350,00.";
      return { date, amount_cents: cents, reason, person, description: description.trim() };
    });
  }

  return (
    <FormShell title={initial ? "Edita l’ingrés perdut" : "Nou ingrés perdut"} busy={busy} error={error} onCancel={onCancel} onSubmit={submit}>
      <p className="costs-note">Exemple: en una baixa, els 3 primers dies no es cobren i del 4t al 20è es cobra el 60 % de la base. Anota la diferència amb el sou habitual.</p>
      <label className="costs-field"><span>Import perdut (€)</span>
        <input aria-label="Import perdut (€)" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="350,00" required />
      </label>
      <label className="costs-field"><span>Data</span>
        <input aria-label="Data" type="date" value={date} max={maxDate} onChange={(e) => setDate(e.target.value)} required />
      </label>
      <label className="costs-field"><span>Motiu</span>
        <select aria-label="Motiu" value={reason} onChange={(e) => setReason(e.target.value as IncomeReason)}>
          {Object.entries(INCOME_REASON_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <label className="costs-field"><span>Qui deixa de cobrar</span>
        <select aria-label="Qui deixa de cobrar" value={person} onChange={(e) => setPerson(e.target.value as IncomePerson)}>
          {Object.entries(INCOME_PERSON_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <label className="costs-field"><span>Descripció (opcional)</span>
        <input aria-label="Descripció (opcional)" value={description} maxLength={200} onChange={(e) => setDescription(e.target.value)} />
      </label>
      <AttachmentField
        label="Justificant (nòmina, comunicat de baixa, carta de l’empresa…)"
        stored={initial?.has_document ? (
          <FileLink path={`/income-losses/${initial.id}/document`} kind={initial.document_kind} version={0}
            label="Veure el justificant desat" alt="Justificant desat" />
        ) : null}
        change={proof}
        onChange={setProof}
      />
    </FormShell>
  );
}

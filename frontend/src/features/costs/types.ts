// Tipus propis del mòdul Cost ocult (contracte HTTP v1, docs/contracts.md).

export type Category = "therapy" | "transport" | "adaptation" | "care" | "medication" | "other";
export type ExpenseStatus = "paid" | "planned";
export type AidType = "disability" | "dependence" | "benefit" | "other";
export type AidStatus = "pending" | "approved" | "denied" | "withdrawn";

export type Expense = {
  id: string;
  date: string;
  category: Category;
  amount_cents: number;
  title: string;
  description: string;
  status: ExpenseStatus;
  aid_ids: string[];
  has_receipt: boolean;
  receipt_kind: FileKind | null;
};
export type FileKind = "image" | "pdf";
export type ExpenseInput = Omit<Expense, "id" | "has_receipt" | "receipt_kind">;

export type Aid = {
  id: string;
  type: AidType;
  applied_on: string;
  /** Data de la valoració (entrevista al CAD o visita a domicili). */
  assessed_on: string | null;
  status: AidStatus;
  resolved_on: string | null;
  /** Dependència: aprovació del Programa Individual d'Atenció. */
  pia_on: string | null;
  /** Resultat de la resolució, p. ex. «45 %» o «Grau II». */
  outcome: string;
  expected_cents: number | null;
  description: string;
};
export type AidInput = Omit<Aid, "id">;

export type Payment = {
  id: string;
  date: string;
  amount_cents: number;
  expense_id: string | null;
  aid_id: string | null;
};
export type PaymentInput = Omit<Payment, "id">;

export type CareTask = "personal" | "home" | "accompany" | "admin" | "supervision" | "other";
export type CareLog = { id: string; date: string; minutes: number; carer: string; task: CareTask; description: string };
export type CareLogInput = Omit<CareLog, "id">;

export type IncomeReason = "sick_leave" | "reduced_hours" | "unpaid_leave" | "job_loss" | "early_retirement" | "other";
export type IncomePerson = "patient" | "carer";
export type IncomeLoss = {
  id: string; date: string; amount_cents: number; reason: IncomeReason; person: IncomePerson; description: string;
  has_document: boolean; document_kind: FileKind | null;
};
export type IncomeLossInput = Omit<IncomeLoss, "id" | "has_document" | "document_kind">;

export type AidSummary = {
  aid_id: string;
  type: AidType;
  legal_days: number | null;
  overdue_days: number | null;
  care_minutes: number;
  income_loss_cents: number;
  cutoff: string;
  first_payment_on: string | null;
  days_to_resolution: number | null;
  days_to_first_payment: number | null;
  elapsed_days: number;
  gross_cents: number;
  historical_net_cents: number;
  current_net_cents: number;
};

export type CostSummary = {
  currency: "EUR";
  as_of: string;
  gross_cents: number;
  reimbursements_cents: number;
  net_cents: number;
  unallocated_aid_cents: number;
  waiting: { gross_cents: number; historical_net_cents: number; current_net_cents: number };
  by_category: Record<string, number>;
  by_month: Record<string, number>;
  by_aid: AidSummary[];
  care: {
    total_minutes: number; waiting_minutes: number; hour_value_cents: number;
    total_value_cents: number; waiting_value_cents: number; by_task: Record<string, number>;
  };
  income_loss: { total_cents: number; waiting_cents: number; by_reason: Record<string, number> };
  burden: { waiting_cents: number; total_cents: number };
};

export const CATEGORY_LABELS: Record<Category, string> = {
  therapy: "Teràpies",
  transport: "Transport",
  adaptation: "Adaptacions",
  care: "Cures pagades",
  medication: "Medicació",
  other: "Altres",
};

export const EXPENSE_STATUS_LABELS: Record<ExpenseStatus, string> = {
  paid: "Pagada",
  planned: "Prevista",
};

export const AID_TYPE_LABELS: Record<AidType, string> = {
  disability: "Discapacitat",
  dependence: "Dependència",
  benefit: "Prestació",
  other: "Altres",
};

export const AID_STATUS_LABELS: Record<AidStatus, string> = {
  pending: "Pendent",
  approved: "Aprovada",
  denied: "Denegada",
  withdrawn: "Desistida",
};

export const CARE_TASK_LABELS: Record<CareTask, string> = {
  personal: "Higiene i cura personal",
  home: "Tasques de casa",
  accompany: "Acompanyament (visites, teràpies)",
  admin: "Tràmits i paperassa",
  supervision: "Vigilància o companyia",
  other: "Altres",
};

export const INCOME_REASON_LABELS: Record<IncomeReason, string> = {
  sick_leave: "Baixa mèdica",
  reduced_hours: "Reducció de jornada",
  unpaid_leave: "Excedència o permís sense sou",
  job_loss: "Pèrdua de la feina",
  early_retirement: "Jubilació o incapacitat anticipada",
  other: "Altres",
};

export const INCOME_PERSON_LABELS: Record<IncomePerson, string> = {
  patient: "Jo",
  carer: "Una persona que em cuida",
};

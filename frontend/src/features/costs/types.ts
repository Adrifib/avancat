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
  description: string;
  status: ExpenseStatus;
  aid_ids: string[];
};
export type ExpenseInput = Omit<Expense, "id">;

export type Aid = {
  id: string;
  type: AidType;
  applied_on: string;
  status: AidStatus;
  resolved_on: string | null;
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

export type AidSummary = {
  aid_id: string;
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
};

export const CATEGORY_LABELS: Record<Category, string> = {
  therapy: "Teràpies",
  transport: "Transport",
  adaptation: "Adaptacions",
  care: "Cures",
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

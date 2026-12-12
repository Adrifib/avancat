import type { Me } from "../types";

export type ProContact = { center: string; phone: string | null; email: string | null; hours: string };
export type ProMe = Me & { contact: ProContact | null };
export type Author = { username: string; badge: "verified_professional" | null; fictitious: boolean; avatar?: string | null };
export type PatientContact = { phone: string | null; email: string | null; preferred: "chat" | "phone" | "email"; notes: string };
export type Permissions = { daily: boolean; episodes: boolean; predictions: boolean; costs: boolean; reports: boolean };
export type RelationDetail = {
  id: string;
  status: "pending" | "active" | "rejected" | "revoked";
  my_side: "patient" | "professional";
  counterpart: Author;
  disease?: string | null;
  disease_label?: string | null;
  requested_at: string;
  accepted_at: string | null;
  rejected_at: string | null;
  revoked_at: string | null;
  permissions: Permissions;
  requested_by: "patient" | "professional";
  can_answer: boolean;
  unread: number;
  open_medication_requests: number;
  reports: { available: boolean; shared: boolean; reason: string | null; total?: number; unread?: number };
  patient_contact?: PatientContact | null;
};
export type Message = { id: string; from: "patient" | "professional"; body: string; created_at: string; mine: boolean; read_at: string | null };
export type MedicationRequest = {
  id: string; kind: "renewal" | "new" | "change" | "other"; medication: string; note: string;
  status: "pending" | "accepted" | "rejected" | "needs_visit" | "cancelled"; response: string | null;
  created_at: string; answered_at: string | null;
};
export type ProReport = {
  id: string; kind: "weekly" | "crisis"; title: string; period_start: string; period_end: string;
  created_at: string; highlight: string | null; read_at: string | null;
};

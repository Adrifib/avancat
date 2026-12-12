export type Consent = { health: boolean; weather: boolean; research: boolean };
export type Location = { mode: "city" | "gps"; city?: string; latitude?: number; longitude?: number };
export type Values = Record<string, number | null>;
export type PatientProfile = {
  complete: boolean;
  timezone: string;
  /** Malaltia del pacient (ms, alzheimer, parkinson, als, huntington, duchenne, mg, sma). Inmutable un cop triada. */
  disease?: string | null;
  diagnosis?: string | null;
  favorites?: string[];
  baseline?: Values;
  heat_sensitivity?: number | null;
  cold_sensitivity?: number | null;
  typical_sleep?: number | null;
  triggers?: string[];
  prior_frequency?: string | null;
  prior_impact?: number | null;
  prior_signs?: string[];
  last_worsening?: string | null;
  location?: Location | null;
};
export type Session = {
  user: { id: string; alias: string; name: string; demo: boolean };
  profile: PatientProfile;
  consents: Consent & { version: string; updated_at: string };
  today: string;
};
export type CatalogItem = { id: string; label: string; category: string; kind: string; options: string[] };
export type Weather = {
  source: "forecast" | "live" | "cache" | "synthetic" | "missing";
  provider?: string | null;
  issued_at?: string | null;
  valid_from?: string | null;
  valid_to?: string | null;
  temperature_c?: number | null;
  temperature_max_c?: number | null;
  temperature_min_c?: number | null;
  humidity_pct?: number | null;
  pressure_hpa?: number | null;
  temperature_change_c?: number | null;
  temperature_range_c?: number | null;
};
export type Daily = {
  date: string;
  timezone: string;
  values: Values;
  usual: boolean;
  worsening: boolean | null;
  complete: boolean;
  weather: Weather | null;
  created_at?: string;
  updated_at: string;
};
export type Journal = { entries: Daily[]; streak: { current: number; best: number } };
export type SymptomChange = "new" | "usual_worse" | "unknown";
export type ReportedType = "relapse" | "pseudo" | "fatigue" | "other";
export type TypeSource = "suspected" | "self_reported" | "clinician_reported";
export type EpisodeInput = {
  start_at: string; end_at: string | null; symptoms: string[]; intensity: number;
  impact: number; infection: boolean | null; classification: string; notes: string;
  /** Optional provenance (contract "Revisión del predictor tras PR #4"). Older rows may lack it. */
  symptom_change?: SymptomChange | null;
  reported_type?: ReportedType | null;
  type_source?: TypeSource | null;
  /** Signes d'un possible brot (pèrdua de visió, d'audició...). */
  crisis_signs?: string[] | null;
};
export type CrisisSign =
  | "vision_loss" | "double_vision" | "hearing_loss" | "speech" | "balance" | "numbness"
  | "limb_weakness" | "facial" | "bladder" | "cognitive" | "other";
export const CRISIS_SIGNS: [CrisisSign, string][] = [
  ["vision_loss", "Pèrdua de visió o visió borrosa"],
  ["double_vision", "Visió doble"],
  ["hearing_loss", "Pèrdua d’audició"],
  ["speech", "Dificultat per parlar o empassar"],
  ["balance", "Vertigen o pèrdua d’equilibri"],
  ["numbness", "Formigueig o pèrdua de sensibilitat"],
  ["limb_weakness", "Pèrdua de força en braços o cames"],
  ["facial", "Debilitat o dolor a la cara"],
  ["bladder", "Pèrdua de control de la bufeta o l’intestí"],
  ["cognitive", "Confusió o problemes de memòria"],
  ["other", "Altres signes nous"],
];
export type Episode = EpisodeInput & { id: string; recorded_at?: string | null; updated_at?: string | null };
export type Window = { id: string; start_at: string; end_at: string; episode_suggested?: boolean };
export type Outcome = Window & { worsening: boolean | null; updated_at: string };
export type Factor = { id: string; label: string; contribution: number };
export type ConfidenceLevel = "low" | "medium" | "high";
export type TypeScope = "synthetic_demo" | "unavailable";
export type EpisodeType = {
  id: "relapse" | "pseudo" | "fatigue";
  label: string;
  share: number | null;
  probability: number | null;
  confidence_level: ConfidenceLevel;
  diary_episodes: number;
};
export type Prediction = {
  id: string | null;
  target_window: Window | null;
  generated_at: string;
  score: number | null;
  model_version: string;
  model_source: string;
  data_sufficiency: { level: "insufficient" | "preliminary" | "personal"; coverage: number; label_count: number };
  confidence?: { value: number; level: ConfidenceLevel } | null;
  type_scope?: TypeScope;
  episode_types?: EpisodeType[];
  type_model_version?: string;
  factors: Factor[];
  missing_inputs: string[];
  disclaimer: string;
  weather: Weather | null;
};
export type Forecast = {
  current: Prediction;
  pending: Window[];
  outcomes: Outcome[];
  /** A possible brot started in the last 7 days. It never changes the score. */
  recent_crisis: boolean;
  model: { label_count: number; version: string; revision: string | number };
};
export type VoiceStatus = { transcription: boolean; max_seconds: number };
export type VoiceResult = {
  transcript: string;
  values: Record<string, number>;
  mentioned: string[];
  usual: boolean;
  worsening: boolean | null;
};

export type UsernameCode = "format" | "reserved" | "identifier" | "taken";
export type UsernameCheck = { available: boolean; code: UsernameCode | null; detail: string | null };
export type AccountRole = "patient" | "professional";
export type Verification = "pending" | "verified" | "rejected";
export type Badge = "verified_professional" | null;
export type Me = {
  username: string | null;
  avatar?: string | null;
  role: AccountRole;
  verification: Verification | null;
  badge: Badge;
  fictitious: boolean;
  can_post_professional: boolean;
};
export type Author = { username: string; badge: Badge; fictitious: boolean; avatar?: string | null };
export type Channel = {
  id: "general" | "consells" | "experiencies" | "professionals" | "fora-de-context";
  name: string;
  description: string;
  professional_only: boolean;
  can_post: boolean;
  post_count: number;
  last_post_at: string | null;
};
export type Post = {
  id: string;
  channel_id: string;
  body: string;
  created_at: string;
  author: Author;
  mine: boolean;
  reply_to: string | null;
};
export type PostsPage = { posts: Post[]; next_before: string | null };
export type Permissions = {
  daily: boolean;
  episodes: boolean;
  predictions: boolean;
  costs: boolean;
  reports: boolean;
};
export type Relation = {
  id: string;
  status: "pending" | "active" | "rejected" | "revoked";
  my_side: AccountRole;
  counterpart: Author;
  requested_at: string;
  accepted_at: string | null;
  rejected_at: string | null;
  revoked_at: string | null;
  permissions: Permissions;
};

// Relació amb un professional: canals que s'obren en acceptar-la (docs/professional-web.md).
export type PatientContact = { phone: string | null; email: string | null; preferred: "chat" | "phone" | "email"; notes: string };
export type ProfessionalContact = { center: string; phone: string | null; email: string | null; hours: string };
export type RelationDetail = Relation & {
  requested_by: "patient" | "professional";
  can_answer: boolean;
  unread: number;
  open_medication_requests: number;
  reports: ReportStatus;
  professional_contact?: ProfessionalContact | null;
  my_contact?: PatientContact | null;
};
export type CareMessage = { id: string; from: "patient" | "professional"; body: string; created_at: string; mine: boolean; read_at: string | null };
export type MedicationKind = "renewal" | "new" | "change" | "other";
export type MedicationRequest = {
  id: string; kind: MedicationKind; medication: string; note: string;
  status: "pending" | "accepted" | "rejected" | "needs_visit" | "cancelled"; response: string | null;
  created_at: string; answered_at: string | null;
};

export type ReportStatus = {
  available: boolean;
  shared: boolean;
  reason: "relation_inactive" | "reports_not_shared" | "health_consent_revoked" | null;
  total?: number;
  unread?: number;
};
export type ReportSummary = {
  id: string;
  kind: "weekly" | "crisis";
  title: string;
  period_start: string;
  period_end: string;
  created_at: string;
  highlight: string | null;
  read_at?: string | null;
};
export type ReportList = { reports: ReportSummary[]; shared_with: string[] };

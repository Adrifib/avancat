export type Consent = { health: boolean; weather: boolean; research: boolean };
export type Location = { mode: "city" | "gps"; city?: string; latitude?: number; longitude?: number };
export type Values = Record<string, number | null>;
export type PatientProfile = {
  complete: boolean;
  timezone: string;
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
export type EpisodeKind = "relapse" | "pseudo" | "fatigue";
export type ReportedEpisodeType = EpisodeKind | "other";
export type EpisodeTypeSource = "suspected" | "self_reported" | "clinician_reported";
export type SymptomChange = "new" | "usual_worse" | "unknown";
export type EpisodeInput = {
  start_at: string; end_at: string | null; symptoms: string[]; intensity: number;
  impact: number; infection: boolean | null; classification: string; notes: string;
  symptom_change?: SymptomChange | null;
  reported_type?: ReportedEpisodeType | null;
  type_source?: EpisodeTypeSource | null;
};
export type Episode = EpisodeInput & {
  id: string;
  recorded_at?: string | null;
  updated_at?: string | null;
};
export type Window = { id: string; start_at: string; end_at: string; episode_suggested?: boolean };
export type Outcome = Window & { worsening: boolean | null; updated_at: string };
export type Factor = { id: string; label: string; contribution: number };
export type EpisodeTypeEstimate = {
  id: EpisodeKind;
  label: string;
  share: number | null;
  probability: number | null;
  confidence_level: "low" | "medium" | "high";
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
  factors: Factor[];
  missing_inputs: string[];
  disclaimer: string;
  weather: Weather | null;
  type_scope?: "synthetic_demo" | "unavailable";
  episode_types?: EpisodeTypeEstimate[];
};
export type Forecast = {
  current: Prediction;
  pending: Window[];
  outcomes: Outcome[];
  model: { label_count: number; version: string; revision: string | number };
};

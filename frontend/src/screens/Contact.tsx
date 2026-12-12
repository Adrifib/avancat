import { api } from "../api";
import CareRelations from "../features/profile/CareRelations";
import "../features/profile/Profile.css";
import type { Me } from "../types";
import { ErrorState } from "../ui";
import { useLoad } from "../ui/useLoad";

export default function Contact() {
  // El rol decideix si es pot demanar una associació; la llista de relacions no en depèn.
  const { data: account, error, reload } = useLoad(() => api<Me>("/community/me"));
  return (
    <div className="profile-layout">
      <h1>Contacte professional</h1>
      {error && <ErrorState message={error} onRetry={reload} />}
      <CareRelations role={account?.role} />
    </div>
  );
}

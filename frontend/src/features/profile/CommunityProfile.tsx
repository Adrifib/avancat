import { useState } from "react";
import type { FormEvent } from "react";
import { api, errorMessage } from "../../api";
import AvatarPicker from "../forum/AvatarPicker";
import { CommunityBadges, UsernameForm } from "../forum/CommunityIdentity";
import type { Me, Verification } from "../../types";
import { Button, ErrorState, Loading } from "../../ui";
import { useLoad } from "../../ui/useLoad";
import CareRelations from "./CareRelations";

const VERIFICATION: Record<Verification, string> = {
  pending: "Pendent",
  verified: "Verificat",
  rejected: "Rebutjat",
};

export default function CommunityProfile() {
  const { data: account, error, loading, reload, setData } = useLoad(() => api<Me>("/community/me"));
  const [busy, setBusy] = useState(false);
  const [requestError, setRequestError] = useState("");

  async function requestProfessional(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setRequestError("");
    try {
      const next = await api<Me>("/community/professional-request", { method: "POST" });
      setData((current) => current ? { ...next, username: current.username } : next);
    } catch (failure) {
      setRequestError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <section className="profile-section" aria-labelledby="profile-community-title">
        <h2 id="profile-community-title">Comunitat</h2>
        {loading && !account && <Loading label="Carregant el perfil de comunitat…" />}
        {error && <ErrorState message={error} onRetry={reload} />}
        {account && (
          <>
            <dl className="profile-details">
              <dt>Rol</dt><dd>{account.role === "patient" ? "Pacient" : "Professional sanitari"}</dd>
              <dt>Verificació</dt><dd role="status">{account.verification ? VERIFICATION[account.verification] : "No aplicable"}</dd>
              {account.badge && (
                <><dt>Distintiu</dt><dd className="community-author"><CommunityBadges {...account} /></dd></>
              )}
              {account.fictitious && !account.badge && <><dt>Demostració</dt><dd>Compte fictici</dd></>}
            </dl>
            <AvatarPicker account={account} onSaved={(next) => setData((current) => current ? { ...current, avatar: next.avatar } : next)} />
            <UsernameForm username={account.username}
              onSaved={(next) => setData((current) => current ? { ...current, username: next.username } : next)} />
            {(account.role === "patient" || account.verification !== "verified") && (
              <p className="note" id="professional-request-help">La sol·licitud no dona cap privilegi fins que es verifiqui el compte.</p>
            )}
            {requestError && <ErrorState message={requestError} />}
            {account.role === "patient" && (
              <form className="row" onSubmit={requestProfessional}>
                <Button type="submit" variant="secondary" disabled={busy} aria-describedby="professional-request-help">
                  {busy ? "Enviant la sol·licitud…" : "Sóc professional sanitari"}
                </Button>
              </form>
            )}
          </>
        )}
      </section>
      <CareRelations role={account?.role} />
    </>
  );
}

import { api } from "../../api";
import AvatarPicker from "../forum/AvatarPicker";
import { CommunityBadges, UsernameForm } from "../forum/CommunityIdentity";
import type { Me, Verification } from "../../types";
import { ErrorState, Loading } from "../../ui";
import { useLoad } from "../../ui/useLoad";
import CareRelations from "./CareRelations";

const VERIFICATION: Record<Verification, string> = {
  pending: "Pendent",
  verified: "Verificat",
  rejected: "Rebutjat",
};

// El rol no es pot canviar des de l'app: els comptes professionals es gestionen a la web de professionals.
export default function CommunityProfile() {
  const { data: account, error, loading, reload, setData } = useLoad(() => api<Me>("/community/me"));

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
              {account.verification && <><dt>Verificació</dt><dd role="status">{VERIFICATION[account.verification]}</dd></>}
              {account.badge && (
                <><dt>Distintiu</dt><dd className="community-author"><CommunityBadges {...account} /></dd></>
              )}
              {account.fictitious && !account.badge && <><dt>Demostració</dt><dd>Compte fictici</dd></>}
            </dl>
            <AvatarPicker account={account} onSaved={(next) => setData((current) => current ? { ...current, avatar: next.avatar } : next)} />
            <UsernameForm username={account.username}
              onSaved={(next) => setData((current) => current ? { ...current, username: next.username } : next)} />
          </>
        )}
      </section>
      <CareRelations role={account?.role} />
    </>
  );
}

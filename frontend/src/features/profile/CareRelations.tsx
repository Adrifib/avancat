import { useId, useState } from "react";
import type { FormEvent } from "react";
import { ApiError, api, errorMessage, write } from "../../api";
import type { AccountRole, Permissions, Relation } from "../../types";
import { Button, Empty, ErrorState, Field, Loading } from "../../ui";
import { useLoad } from "../../ui/useLoad";
import { CommunityAuthor } from "../forum/CommunityIdentity";

const RELATIONS_PATH = "/care/relations";
const STATUSES: Record<Relation["status"], string> = {
  pending: "Pendent",
  active: "Activa",
  rejected: "Rebutjada",
  revoked: "Revocada",
};
const PERMISSIONS: Record<keyof Permissions, string> = {
  daily: "Diari",
  episodes: "Episodis",
  predictions: "Prediccions",
  costs: "Costos",
  reports: "Informes",
};
const PERMISSION_KEYS = Object.keys(PERMISSIONS) as (keyof Permissions)[];
type Action = "accept" | "reject" | "revoke";

export default function CareRelations({ role }: { role?: AccountRole }) {
  const { data, error, loading, reload, setData } = useLoad(() => api<Relation[]>(RELATIONS_PATH));
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [notice, setNotice] = useState("");
  const inputId = useId();

  async function run(task: () => Promise<Relation>, success: string, creating = false) {
    if (busy || loading) return;
    setBusy(true);
    setFailure("");
    setNotice("");
    try {
      const relation = await task();
      setData((items) => items?.some(({ id }) => id === relation.id)
        ? items.map((item) => item.id === relation.id ? relation : item)
        : [relation, ...(items ?? [])]);
      setNotice(success);
      if (creating) setUsername("");
    } catch (error) {
      if (creating && error instanceof ApiError && error.status === 404) {
        setFailure("No s’ha trobat cap professional verificat amb aquest nom d’usuari.");
      } else if (creating && error instanceof ApiError && error.status === 409) {
        setFailure("Ja hi tens una relació pendent o activa.");
      } else {
        setFailure(errorMessage(error));
      }
    } finally {
      setBusy(false);
    }
  }

  function requestRelation(event: FormEvent) {
    event.preventDefault();
    if (!username.trim()) return;
    void run(() => write<Relation>(RELATIONS_PATH, { professional_username: username.trim() }, "POST"), "Sol·licitud enviada.", true);
  }

  function changeRelation(relation: Relation, action: Action) {
    const path = `${RELATIONS_PATH}/${encodeURIComponent(relation.id)}`;
    void run(() => write<Relation>(path, { action }), "Estat de la relació actualitzat.");
  }

  function savePermissions(relation: Relation, permissions: Permissions) {
    const path = `${RELATIONS_PATH}/${encodeURIComponent(relation.id)}/permissions`;
    void run(() => write<Relation>(path, permissions), "Permisos desats.");
  }

  return (
    <section className="profile-section" aria-labelledby="profile-relations-title">
      <h2 id="profile-relations-title">Professionals associats</h2>
      <p className="note">Els permisos es desen com a preferències. Ara mateix no es comparteix cap dada, encara que marquis un permís.</p>
      {role === "patient" && (
        <form className="stack" onSubmit={requestRelation}>
          <Field label="Nom d’usuari del professional verificat" htmlFor={inputId}>
            <input id={inputId} value={username} required disabled={busy} autoComplete="off" autoCapitalize="none"
              onChange={(event) => setUsername(event.target.value)} />
          </Field>
          <div className="row"><Button type="submit" variant="secondary" disabled={busy || loading || !data || !username.trim()}>
            Demana l’associació
          </Button></div>
        </form>
      )}
      {loading && <Loading label="Carregant les relacions…" />}
      {error && <ErrorState message={error} onRetry={reload} />}
      {failure && <ErrorState message={failure} />}
      <div role="status" className={notice ? "note" : "sr-only"}>{notice}</div>
      {data && (data.length === 0 ? <Empty>Encara no tens cap relació.</Empty> : (
        <ul className="profile-relations">
          {data.map((relation) => {
            const pending = relation.status === "pending";
            const current = pending || relation.status === "active";
            return (
              <li className="stack" key={relation.id}>
                <CommunityAuthor author={relation.counterpart} />
                <p>Estat de la relació · <strong>{STATUSES[relation.status]}</strong></p>
                <RelationPermissions key={JSON.stringify(relation.permissions)} relation={relation}
                  editable={current && relation.my_side === "patient"} busy={busy || loading}
                  onSave={(permissions) => savePermissions(relation, permissions)} />
                {current && (
                  <div className="row">
                    {pending && relation.my_side === "professional" && (
                      <>
                        <Button variant="secondary" disabled={busy || loading} onClick={() => changeRelation(relation, "accept")}>Accepta</Button>
                        <Button variant="secondary" disabled={busy || loading} onClick={() => changeRelation(relation, "reject")}>Rebutja</Button>
                      </>
                    )}
                    <Button variant="danger" disabled={busy || loading} onClick={() => changeRelation(relation, "revoke")}>Revoca</Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      ))}
    </section>
  );
}

function RelationPermissions({ relation, editable, busy, onSave }: {
  relation: Relation;
  editable: boolean;
  busy: boolean;
  onSave: (permissions: Permissions) => void;
}) {
  const [draft, setDraft] = useState(relation.permissions);
  const changed = PERMISSION_KEYS.some((key) => draft[key] !== relation.permissions[key]);

  return (
    <form className="stack" onSubmit={(event) => {
      event.preventDefault();
      if (editable && changed && !busy) onSave(draft);
    }}>
      <fieldset disabled={!editable || busy}>
        <legend>Permisos per a {relation.counterpart.username}</legend>
        {PERMISSION_KEYS.map((key) => (
          <label className="profile-check" key={key}>
            <input type="checkbox" checked={draft[key]} onChange={(event) => {
              const checked = event.currentTarget.checked;
              setDraft((current) => ({ ...current, [key]: checked }));
            }} />
            {PERMISSIONS[key]}
          </label>
        ))}
      </fieldset>
      {editable && <div className="row"><Button type="submit" variant="secondary" disabled={busy || !changed}>Desa els permisos</Button></div>}
    </form>
  );
}

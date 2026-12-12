import { useId, useState } from "react";
import type { FormEvent } from "react";
import { ApiError, api, errorMessage, write } from "../../api";
import type { AccountRole, Permissions, RelationDetail as Relation } from "../../types";
import CareSheet from "../care/CareSheet";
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
// Una relació rebutjada o revocada desapareix: no se'n mostra cap detall, permís ni dada.
const isOpen = (relation: Relation) => relation.status === "pending" || relation.status === "active";
const loadOpen = async () => (await api<Relation[]>(RELATIONS_PATH)).filter(isOpen);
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
  const { data, error, loading, reload, setData } = useLoad(loadOpen);
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [notice, setNotice] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const inputId = useId();

  async function run(task: () => Promise<Relation>, success: string, creating = false) {
    if (busy || loading) return;
    setBusy(true);
    setFailure("");
    setNotice("");
    try {
      const relation = await task();
      if (!isOpen(relation)) {
        setData((items) => (items ?? []).filter(({ id }) => id !== relation.id));
        if (open === relation.id) setOpen(null);
      } else {
        setData((items) => items?.some(({ id }) => id === relation.id)
          ? items.map((item) => item.id === relation.id ? relation : item)
          : [relation, ...(items ?? [])]);
      }
      setConfirming(null);
      setNotice(success);
      if (creating) setUsername("");
    } catch (error) {
      if (creating && error instanceof ApiError && error.status === 404) {
        setFailure("No s’ha trobat cap professional verificat amb aquest nom d’usuari.");
      } else if (creating && error instanceof ApiError && error.status === 409) {
        setFailure("Ja hi tens una relació pendent o activa.");
      } else if (!creating && error instanceof ApiError && error.status === 404) {
        // L'altra part l'ha rebutjada o revocada: desapareix de la llista.
        setOpen(null);
        setNotice("Aquesta relació ja no existeix.");
        void reload();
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
    const success = action === "accept" ? "Relació acceptada."
      : action === "reject" ? "Sol·licitud rebutjada." : "Relació finalitzada.";
    void run(() => write<Relation>(path, { action }), success);
  }

  function savePermissions(relation: Relation, permissions: Permissions) {
    const path = `${RELATIONS_PATH}/${encodeURIComponent(relation.id)}/permissions`;
    void run(() => write<Relation>(path, permissions), "Permisos desats.");
  }

  return (
    <section className="profile-section" aria-labelledby="profile-relations-title">
      <h2 id="profile-relations-title">Professionals associats</h2>
      <p className="note">En acceptar una relació s’obren un xat, peticions de medicació i el contacte amb aquest professional. El permís «Informes» comparteix els teus informes setmanals i de brot (PDF) amb aquest professional; la resta de permisos de moment només es desen com a preferència i no comparteixen cap dada.</p>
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
            const current = isOpen(relation);
            return (
              <li className="stack" key={relation.id} data-testid={`care-relation-${relation.counterpart.username}`}>
                <CommunityAuthor author={relation.counterpart} withAvatar />
                <p>Estat de la relació · <strong>{STATUSES[relation.status]}</strong>
                  {relation.unread > 0 && <> · <span className="care-badge" aria-label={`${relation.unread} missatges nous`}>{relation.unread}</span></>}
                </p>
                {relation.can_answer && (
                  <div className="care-invite stack" data-testid="care-invite">
                    <p><strong>{relation.counterpart.username}</strong> vol fer-te seguiment. Si acceptes, s’obren un xat directe, les peticions de medicació i el contacte. No es comparteix cap dada clínica.</p>
                    <div className="row">
                      <Button disabled={busy || loading} onClick={() => changeRelation(relation, "accept")} data-testid="care-accept">Accepta</Button>
                      <Button variant="secondary" disabled={busy || loading} onClick={() => changeRelation(relation, "reject")}>Rebutja</Button>
                    </div>
                  </div>
                )}
                {pending && !relation.can_answer && <p className="note">Esperant que l’altra part respongui.</p>}
                {relation.status === "active" && (
                  <div className="row"><Button onClick={() => setOpen(relation.id)} data-testid="care-open">Obre el xat i la fitxa</Button></div>
                )}
                {current && (
                  <RelationPermissions key={JSON.stringify(relation.permissions)} relation={relation}
                    editable={relation.my_side === "patient"} busy={busy || loading}
                    onSave={(permissions) => savePermissions(relation, permissions)} />
                )}
                {current && (confirming === relation.id ? (
                  <div className="stack">
                    <p>Es tancaran el xat, les peticions, els permisos i el contacte amb {relation.counterpart.username}, i la relació desapareixerà de la llista.</p>
                    <div className="row">
                      <Button variant="danger" disabled={busy || loading} onClick={() => changeRelation(relation, "revoke")}>Confirma la revocació</Button>
                      <Button variant="ghost" onClick={() => setConfirming(null)}>Cancel·la</Button>
                    </div>
                  </div>
                ) : (
                  <div className="row">
                    <Button variant="ghost" disabled={busy || loading} onClick={() => setConfirming(relation.id)}>{pending ? "Retira" : "Revoca"}</Button>
                  </div>
                ))}
              </li>
            );
          })}
        </ul>
      ))}
      {open && <CareSheet id={open} onClose={() => { setOpen(null); void reload(); }} onChange={() => void reload()} />}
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

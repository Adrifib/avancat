import { ChevronRight, ShieldCheck, Stethoscope } from "lucide-react";
import { useState } from "react";
import { api, errorMessage, write } from "../../api";
import type { RelationDetail } from "../../types";
import { Button, ErrorState } from "../../ui";
import { useLoad } from "../../ui/useLoad";
import Avatar from "../forum/Avatar";
import CareSheet from "./CareSheet";
import "./care.css";

/** Accés directe des d'Avui al xat amb l'equip sanitari i a les invitacions pendents. */
export default function CareCard() {
  const { data, error, reload } = useLoad(() => api<RelationDetail[]>("/care/relations"));
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");

  const active = (data ?? []).filter((item) => item.status === "active");
  const invitations = (data ?? []).filter((item) => item.can_answer);
  if (!data && !error) return null;
  if (data && active.length === 0 && invitations.length === 0) return null;

  async function answer(relation: RelationDetail, action: "accept" | "reject") {
    setBusy(true);
    setFailure("");
    try {
      await write(`/care/relations/${encodeURIComponent(relation.id)}`, { action });
      await reload();
    } catch (problem) {
      setFailure(errorMessage(problem));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack care-card" aria-labelledby="care-card-title" data-testid="care-card">
      <h2 id="care-card-title" className="care-card-title"><Stethoscope size={20} aria-hidden="true" /> El teu equip sanitari</h2>
      {error && <ErrorState message={error} onRetry={reload} />}
      {failure && <ErrorState message={failure} />}
      {active.length > 0 && (
        <ul className="care-team">
          {active.map((relation) => (
            <li key={relation.id}>
              <button type="button" className="care-team-item" onClick={() => setOpen(relation.id)}
                data-testid={`care-chat-${relation.counterpart.username}`}>
                <Avatar username={relation.counterpart.username} avatar={relation.counterpart.avatar} size={44} />
                <span className="care-team-who">
                  <strong className="care-team-name">{relation.counterpart.username}</strong>
                  <span className="care-team-meta">
                    {relation.counterpart.badge === "verified_professional" && <><ShieldCheck size={14} aria-hidden="true" />Professional verificat</>}
                    {relation.counterpart.fictitious && <span className="care-team-fict">· fictici</span>}
                  </span>
                  <span className={relation.unread > 0 ? "care-team-news" : "note"}>
                    {relation.unread > 0 ? (relation.unread === 1 ? "1 missatge nou" : `${relation.unread} missatges nous`) : "Obre el xat"}
                  </span>
                </span>
                {relation.unread > 0 && <span className="care-badge" aria-hidden="true">{relation.unread}</span>}
                <ChevronRight size={20} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {invitations.map((relation) => (
        <div key={relation.id} className="care-invite stack" data-testid={`care-card-invite-${relation.counterpart.username}`}>
          <p><strong>{relation.counterpart.username}</strong> vol fer-te seguiment. Si acceptes, s’obren el xat, les peticions de medicació i el contacte. No es comparteix cap dada clínica.</p>
          <div className="row">
            <Button disabled={busy} onClick={() => void answer(relation, "accept")}>Accepta</Button>
            <Button variant="secondary" disabled={busy} onClick={() => void answer(relation, "reject")}>Ara no</Button>
          </div>
        </div>
      ))}
      {open && <CareSheet id={open} onClose={() => { setOpen(null); void reload(); }} onChange={() => void reload()} />}
    </section>
  );
}

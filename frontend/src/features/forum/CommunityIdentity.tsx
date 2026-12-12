import { ShieldCheck } from "lucide-react";
import { useId, useState } from "react";
import type { FormEvent } from "react";
import { errorMessage, write } from "../../api";
import type { Author, Me } from "../../types";
import { Button, ErrorState, Field } from "../../ui";
import Avatar from "./Avatar";
import "./forum.css";

export function CommunityAuthor({ author, withAvatar = false, size = 36 }: { author: Author; withAvatar?: boolean; size?: number }) {
  return (
    <span className="community-author">
      {withAvatar && <Avatar username={author.username} avatar={author.avatar} size={size} />}
      <strong>{author.username}</strong><CommunityBadges {...author} />
    </span>
  );
}

export function CommunityBadges({ badge, fictitious }: Pick<Me, "badge" | "fictitious">) {
  return (
    <>
      {badge === "verified_professional" && (
        <span className="community-badge"><ShieldCheck size={16} aria-hidden="true" />Professional verificat</span>
      )}
      {fictitious && <span className="note">fictici</span>}
    </>
  );
}

export function UsernameForm({ username, onSaved }: { username: string | null; onSaved: (account: Me) => void }) {
  const [value, setValue] = useState(username ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const id = useId();

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !value || value === username) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const next = await write<Me>("/community/me", { username: value });
      setValue(next.username ?? "");
      onSaved(next);
      setNotice("Nom d’usuari desat.");
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={save} aria-busy={busy}>
      <Field label="Nom d’usuari públic" htmlFor={id} hint="És el nom que veurà la comunitat. Fes servir un nom fictici.">
        <input id={id} value={value} required disabled={busy} autoComplete="off" autoCapitalize="none" spellCheck={false}
          aria-describedby={`${id}-hint`} onChange={(event) => {
            setValue(event.target.value);
            setError("");
            setNotice("");
          }} />
      </Field>
      {error && <ErrorState message={error} />}
      <div className="row">
        <Button type="submit" variant="secondary" disabled={busy || !value || value === username}>Desa el nom d’usuari</Button>
      </div>
      <div role="status" className={notice ? "note" : "sr-only"}>{notice}</div>
    </form>
  );
}

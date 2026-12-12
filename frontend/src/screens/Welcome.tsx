import { Sunrise } from "lucide-react";
import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { api, errorMessage, write } from "../api";
import type { Session } from "../types";
import { Button, ErrorState, Field } from "../ui";

type Mode = "start" | "register" | "login";

export default function Welcome({ onSession }: { onSession: (session: Session, fresh?: boolean) => void }) {
  const [mode, setMode] = useState<Mode>("start");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [alias, setAlias] = useState("DEMO-");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const sending = useRef(false);

  async function run(action: () => Promise<Session>, fresh = false) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      onSession(await action(), fresh);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const normalized = alias.trim().toUpperCase();
    if (!/^DEMO-[A-Z0-9]{4,16}$/.test(normalized)) {
      setError("L’identificador ha de tenir el format DEMO- seguit de 4 a 16 lletres o xifres.");
      return;
    }
    if (password.length < 8) {
      setError("La contrasenya ha de tenir almenys 8 caràcters.");
      return;
    }
    if (mode === "register") {
      void run(() => write<Session>("/auth/register", { alias: normalized, password, name: name.trim() || "Sense nom" }, "POST"), true);
    } else {
      void run(() => write<Session>("/auth/login", { alias: normalized, password }, "POST"));
    }
  }

  return (
    <main className="welcome">
      <div className="welcome-brand" aria-hidden="true">
        <span className="brand-mark"><Sunrise size={34} /></span>
      </div>
      <h1>Demà, millor</h1>
      <p className="lead">Un diari per observar els teus patrons i veure les despeses mentre esperes els ajuts.</p>
      <p className="note">Prototip amb dades fictícies.</p>

      {error && <ErrorState message={error} />}

      {mode === "start" ? (
        <div className="stack">
          <Button data-testid="welcome-demo" disabled={busy} onClick={() => run(() => api<Session>("/auth/demo", { method: "POST" }))}>
            {busy ? "Preparant la demo…" : "Prova la demo"}
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => { setMode("register"); setError(null); }}>Crea un compte fictici</Button>
          <Button variant="ghost" disabled={busy} onClick={() => { setMode("login"); setError(null); }}>Ja tinc compte</Button>
        </div>
      ) : (
        <form className="stack" onSubmit={submit} noValidate>
          <h2>{mode === "register" ? "Compte fictici" : "Accés"}</h2>
          <Field label="Identificador" htmlFor="alias" hint="Format DEMO-XXXX. No facis servir el DNI/NIE ni dades reals.">
            <input id="alias" aria-describedby="alias-hint" autoComplete="username" autoCapitalize="characters" spellCheck={false} maxLength={21}
              disabled={busy} value={alias} onChange={(event) => setAlias(event.target.value)} />
          </Field>
          {mode === "register" && (
            <Field label="Nom o àlies" htmlFor="name">
              <input id="name" autoComplete="nickname" maxLength={100} disabled={busy} value={name} onChange={(event) => setName(event.target.value)} />
            </Field>
          )}
          <Field label="Contrasenya" htmlFor="password" hint="Mínim 8 caràcters.">
            <input id="password" aria-describedby="password-hint" type="password" autoComplete={mode === "register" ? "new-password" : "current-password"}
              disabled={busy} value={password} onChange={(event) => setPassword(event.target.value)} />
          </Field>
          <Button type="submit" disabled={busy}>{mode === "register" ? "Crea el compte" : "Entra"}</Button>
          <Button variant="ghost" disabled={busy} onClick={() => { setMode("start"); setError(null); }}>Torna</Button>
        </form>
      )}
    </main>
  );
}

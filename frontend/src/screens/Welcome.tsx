import { LineChart, ShieldCheck, WalletCards } from "lucide-react";
import { useState } from "react";
import type { FormEvent } from "react";
import { api, errorMessage, write } from "../api";
import { register, useUsernameCheck } from "../features/forum/registration";
import type { Session } from "../types";
import { Button, ErrorState, Field } from "../ui";
import { useBack } from "../ui/useBack";

type Mode = "start" | "register" | "login";

type Props = {
  onSession: (session: Session, fresh?: boolean) => void;
  /** Only when this browser already has a session open. */
  onResume?: () => void;
};

export default function Welcome({ onSession, onResume }: Props) {
  const [mode, setMode] = useState<Mode>("start");
  useBack(() => { setMode("start"); setError(null); }, mode !== "start");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [alias, setAlias] = useState("DEMO-");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const usernameCheck = useUsernameCheck(mode === "register" ? username : "");

  async function run(action: () => Promise<Session>, fresh = false) {
    setBusy(true);
    setError(null);
    try {
      onSession(await action(), fresh);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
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
      void run(() => register({
        alias: normalized, password, name: name.trim() || "Sense nom", username: username || undefined,
      }), true);
    } else {
      void run(() => write<Session>("/auth/login", { alias: normalized, password }, "POST"));
    }
  }

  return (
    <main className="welcome">
      <div className="welcome-inner">
      <div className="welcome-brand">
        <span className="brand-mark" aria-hidden="true"><img src="/logo.png" width="56" height="56" alt="" /></span>
        <p className="brand">Avança’t<span className="brand-dot">.</span></p>
      </div>
      <h1 className="welcome-hero">Saber avui com estaràs demà.</h1>
      <p className="lead">Un diari breu per conèixer els teus patrons, anticipar un dia més difícil i veure el cost ocult de l’espera.</p>
      <ul className="welcome-points">
        <li><span className="icon-bubble" aria-hidden="true"><LineChart size={20} /></span>Previsió per a les pròximes 24 h, amb la seva confiança</li>
        <li><span className="icon-bubble" aria-hidden="true" style={{ background: "#E3E4F8" }}><ShieldCheck size={20} /></span>Les teves dades són teves: exporta-les o esborra-les</li>
        <li><span className="icon-bubble" aria-hidden="true" style={{ background: "#F6ECD9" }}><WalletCards size={20} /></span>El cost ocult mentre esperes ajudes</li>
      </ul>
      {error && mode !== "register" && <ErrorState message={error} />}

      <div className="welcome-card">
      {mode === "start" ? (
        <div className="stack">
          <Button data-testid="welcome-demo" disabled={busy} onClick={() => run(() => api<Session>("/auth/demo", { method: "POST" }))}>
            {busy ? "Preparant la demo…" : "Prova la demo"}
          </Button>
          <Button variant="secondary" onClick={() => { setMode("register"); setError(null); }}>Crea un compte fictici</Button>
          <Button variant="ghost" onClick={() => { setMode("login"); setError(null); }}>Ja tinc compte</Button>
          {onResume && <Button variant="ghost" data-testid="welcome-resume" disabled={busy} onClick={onResume}>Continua amb la sessió oberta</Button>}
        </div>
      ) : (
        <form className="stack" onSubmit={submit} noValidate>
          <h2>{mode === "register" ? "Compte fictici" : "Accés"}</h2>
          <Field label="Identificador" htmlFor="alias" hint="Format DEMO-XXXX. No facis servir el DNI/NIE ni dades reals.">
            <input id="alias" aria-describedby="alias-hint" autoComplete="username" value={alias} onChange={(event) => setAlias(event.target.value)} />
          </Field>
          {mode === "register" && (
            <>
              <Field label="Nom o àlies" htmlFor="name">
                <input id="name" autoComplete="nickname" value={name} onChange={(event) => setName(event.target.value)} />
              </Field>
              <Field label="Nom d’usuari públic" htmlFor="register-username" hint="Opcional. Tria un nom fictici per al fòrum.">
                <input id="register-username" autoComplete="off" autoCapitalize="none" spellCheck={false}
                  aria-describedby="register-username-hint register-username-status"
                  aria-invalid={usernameCheck?.invalid || undefined} value={username}
                  onChange={(event) => { setUsername(event.target.value); setError(null); }} />
                <p id="register-username-status" className="field-hint" role="status">{usernameCheck?.text}</p>
              </Field>
            </>
          )}
          <Field label="Contrasenya" htmlFor="password" hint="Mínim 8 caràcters.">
            <input id="password" aria-describedby="password-hint" type="password" autoComplete={mode === "register" ? "new-password" : "current-password"}
              value={password} onChange={(event) => setPassword(event.target.value)} />
          </Field>
          {error && mode === "register" && <ErrorState message={error} />}
          <Button type="submit" disabled={busy}>{mode === "register" ? "Crea el compte" : "Entra"}</Button>
          <Button variant="ghost" onClick={() => { setMode("start"); setError(null); }}>Torna</Button>
        </form>
      )}
      </div>
      <p className="note" style={{ textAlign: "center" }}>No fa diagnòstics ni substitueix el teu equip sanitari. Totes les dades d’aquesta versió són fictícies.</p>
      </div>
    </main>
  );
}

import Avatar from "../features/forum/Avatar";
import { BadgeCheck, LogOut, MessagesSquare, Stethoscope, Users } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { ApiError, UNAUTHORIZED_EVENT, api, errorMessage, write } from "../api";
import { ForumScreen } from "../features/forum/ForumScreen";
import { Button, ErrorState, Loading } from "../ui";
import Patients from "./Patients";
import type { ProMe } from "./types";

type Tab = "forum" | "patients";

export function Identity({ me }: { me: ProMe }) {
  return (
    <span className="pro-identity" data-testid="pro-identity">
      {me.username && <Avatar username={me.username} avatar={me.avatar} size={34} />}
      <strong>{me.username}</strong>
      {me.badge === "verified_professional" && (
        <span className="pro-badge"><BadgeCheck size={16} aria-hidden="true" />Professional verificat</span>
      )}
      {me.fictitious && <span className="pro-fictitious">fictici</span>}
    </span>
  );
}

function Login({ onEnter }: { onEnter: (me: ProMe) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<ProMe>) {
    setBusy(true);
    setError(null);
    try {
      onEnter(await action());
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void run(() => write<ProMe>("/pro/auth/login", { username, password }, "POST"));
  }

  return (
    <main className="pro-login">
      <div className="pro-login-inner">
        <div className="welcome-brand">
          <span className="brand-mark" aria-hidden="true"><img src="/logo.png" width="56" height="56" alt="" /></span>
          <p className="brand">demà, millor<span className="brand-dot">.</span> <span className="pro-brand-tag">Professionals</span></p>
        </div>
        <h1>Accés per a professionals sanitaris</h1>
        <p className="muted">Fòrum professional i seguiment dels pacients que t’han acceptat. Aquesta web no mostra cap dada clínica.</p>
        <form className="welcome-card stack" onSubmit={submit} data-testid="pro-login">
          <label className="field">Nom d’usuari
            <input autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} required />
          </label>
          <label className="field">Contrasenya
            <input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required />
          </label>
          {error && <ErrorState message={error} />}
          <Button type="submit" disabled={busy} data-testid="pro-login-submit">Entra</Button>
        </form>
        <Button variant="secondary" disabled={busy} data-testid="pro-demo"
          onClick={() => void run(() => write<ProMe>("/pro/auth/demo", {}, "POST"))}>
          <Stethoscope size={20} aria-hidden="true" />Prova amb un compte professional fictici
        </Button>
        <p className="note">Els comptes professionals es verifiquen manualment. Demanar el rol des de l’app no dona cap privilegi fins que es verifica.</p>
      </div>
    </main>
  );
}

export default function ProApp() {
  const [me, setMe] = useState<ProMe | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("patients");

  const load = useCallback(async () => {
    setError(null);
    try {
      setMe(await api<ProMe>("/pro/me"));
    } catch (failure) {
      if (failure instanceof ApiError && (failure.status === 401 || failure.status === 403)) setMe(null);
      else setError(errorMessage(failure));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const out = () => setMe(null);
    window.addEventListener(UNAUTHORIZED_EVENT, out);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, out);
  }, []);

  async function logout() {
    await api("/pro/auth/logout", { method: "POST" }).catch(() => undefined);
    setMe(null);
  }

  if (error) return <main className="pro-login"><div className="pro-login-inner"><ErrorState message={error} onRetry={load} /></div></main>;
  if (me === undefined) return <Loading label="Obrint la web professional…" />;
  if (me === null) return <Login onEnter={(value) => { setMe(value); setTab("patients"); }} />;

  const tabs: { id: Tab; label: string; Icon: typeof Users }[] = [
    { id: "patients", label: "Pacients", Icon: Users },
    { id: "forum", label: "Fòrum", Icon: MessagesSquare },
  ];
  return (
    <div className="pro-shell">
      <header className="pro-header">
        <div className="pro-header-brand">
          <span className="pro-mark" aria-hidden="true"><img src="/logo.png" width="56" height="56" alt="" /></span>
          <p className="pro-brand">demà, millor<span className="brand-dot">.</span> <span className="pro-brand-tag">Panell professional</span></p>
        </div>
        <nav className="pro-tabs" aria-label="Seccions">
          {tabs.map(({ id, label, Icon }) => (
            <button key={id} type="button" className={tab === id ? "pro-tab pro-tab-on" : "pro-tab"} data-testid={`pro-tab-${id}`}
              aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id)}>
              <Icon size={18} aria-hidden="true" />{label}
            </button>
          ))}
        </nav>
        <div className="pro-header-user">
          <Identity me={me} />
          <button type="button" className="pro-logout" onClick={() => void logout()} data-testid="pro-logout"><LogOut size={18} aria-hidden="true" />Surt</button>
        </div>
      </header>
      <main className="pro-main">
        {tab === "forum"
          ? <div className="pro-forum"><ForumScreen /></div>
          : <Patients me={me} onMe={setMe} />}
      </main>
    </div>
  );
}

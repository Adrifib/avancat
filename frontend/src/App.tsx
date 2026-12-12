import { BookOpen, Coins, Sunrise, UserRound } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, errorMessage, sessionExpiredEvent } from "./api";
import Costs from "./features/costs/Costs";
import Profile from "./features/profile/Profile";
import Checkin from "./screens/Checkin";
import Diary from "./screens/Diary";
import DiarySettings from "./screens/DiarySettings";
import Episodes from "./screens/Episodes";
import Onboarding from "./screens/Onboarding";
import Today from "./screens/Today";
import Welcome from "./screens/Welcome";
import type { CatalogItem, Daily, Journal, Session } from "./types";
import { Button, Dialog, ErrorState, Loading } from "./ui";
import { useLoad } from "./ui/useLoad";

type Tab = "avui" | "diari" | "costs" | "perfil";
type Overlay = { kind: "checkin"; date: string; entry?: Daily | null } | { kind: "episodes" | "settings" } | null;

const TABS = [
  { id: "avui", label: "Avui", Icon: Sunrise },
  { id: "diari", label: "Diari", Icon: BookOpen },
  { id: "costs", label: "Cost ocult", Icon: Coins },
  { id: "perfil", label: "Perfil", Icon: UserRound },
] as const;

function Private({ session, onSession }: { session: Session; onSession: (session: Session | null) => void }) {
  const health = session.consents.health;
  const [tab, setTab] = useState<Tab>(health ? "avui" : "perfil");
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [version, setVersion] = useState(0);
  const [notice, setNotice] = useState("");
  const content = useRef<HTMLElement>(null);
  const overlayTrigger = useRef<HTMLElement>(null);
  const catalog = useLoad(signal => health ? api<CatalogItem[]>("/catalog", { signal }) : Promise.resolve([]), [health]);

  const tabs = health ? TABS : TABS.filter((item) => item.id === "perfil");
  const active = health ? tab : "perfil";

  useEffect(() => {
    window.scrollTo(0, 0);
    content.current?.focus({ preventScroll: true });
  }, [active]);

  useEffect(() => {
    if (overlay || !overlayTrigger.current) return;
    const trigger = overlayTrigger.current;
    overlayTrigger.current = null;
    (trigger.isConnected ? trigger : content.current)?.focus({ preventScroll: true });
  }, [overlay]);

  function open(next: Overlay) {
    if (next && document.activeElement instanceof HTMLElement) {
      overlayTrigger.current = document.activeElement;
    }
    setNotice("");
    setOverlay(next);
  }
  const close = () => setOverlay(null);
  const changed = (message: string) => {
    close();
    setNotice(message);
    setVersion(value => value + 1);
  };

  return (
    <div className="app">
      <a className="skip-link" href="#contingut">Salta al contingut</a>
      <header className="app-header">
        <div><Sunrise size={21} aria-hidden />Demà, millor</div>
        {session.user.demo && <span>Demostració</span>}
      </header>
      <main className="content" id="contingut" ref={content} tabIndex={-1}>
        {!health && (
          <p className="banner" role="status">Activa el permís de salut a Perfil per accedir al diari, la predicció i el cost ocult.</p>
        )}
        {notice && <p className="notice" role="status">{notice}</p>}
        {active === "avui" && (
          <Today today={session.today} timezone={session.profile.timezone} version={version}
            onCheckin={() => open({ kind: "checkin", date: session.today })}
            onEpisodes={() => open({ kind: "episodes" })}
            onDiary={() => setTab("diari")} />
        )}
        {active === "diari" && (
          <Diary catalog={catalog.data ?? []} today={session.today} timezone={session.profile.timezone}
            version={version} onEdit={(date, entry) => open({ kind: "checkin", date, entry })}
            onSettings={() => open({ kind: "settings" })} />
        )}
        {active === "costs" && <Costs />}
        {active === "perfil" && <Profile session={session} onSessionChange={onSession} />}
      </main>

      {overlay && !catalog.data && (
        <LoadingDialog title="Carregant el catàleg" error={catalog.error} onRetry={catalog.reload} onClose={close} />
      )}
      {overlay?.kind === "checkin" && catalog.data && (
        <OpenCheckin key={overlay.date} session={session} catalog={catalog.data} date={overlay.date} entry={overlay.entry}
          onClose={close} onChanged={changed} />
      )}
      {overlay?.kind === "episodes" && catalog.data && (
        <Episodes catalog={catalog.data} timezone={session.profile.timezone} onClose={() => changed("")} />
      )}
      {overlay?.kind === "settings" && catalog.data && (
        <DiarySettings session={session} catalog={catalog.data} onClose={close}
          onSaved={next => { onSession(next); changed("Preferències del diari desades."); }} />
      )}

      <nav className="tabbar" aria-label="Seccions">
        {tabs.map((item) => (
          <button key={item.id} type="button" data-testid={`nav-${item.id}`} aria-current={active === item.id ? "page" : undefined}
            className={active === item.id ? "tab tab-on" : "tab"} onClick={() => { open(null); setTab(item.id); }}>
            <span className="tab-icon"><item.Icon size={21} aria-hidden /></span>
            <span>{item.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}

function LoadingDialog({ title, error, onRetry, onClose }: {
  title: string; error: string | null; onRetry: () => void; onClose: () => void;
}) {
  return (
    <Dialog labelledBy="pending-dialog" onClose={onClose}>
      <div className="sheet-body stack">
        <header className="sheet-head"><h2 id="pending-dialog">{title}</h2><Button variant="ghost" onClick={onClose}>Tanca</Button></header>
        {error ? <ErrorState message={error} onRetry={onRetry} /> : <Loading />}
      </div>
    </Dialog>
  );
}

function OpenCheckin({ session, catalog, date, entry, onClose, onChanged }: {
  session: Session; catalog: CatalogItem[]; date: string; entry?: Daily | null;
  onClose: () => void; onChanged: (message: string) => void;
}) {
  const journal = useLoad(async signal => {
    if (entry !== undefined) return entry;
    const data = await api<Journal>("/daily", { signal });
    return data.entries.find(day => day.date === date) ?? null;
  }, [date, entry]);

  if (journal.loading || journal.error) {
    return <LoadingDialog title="Registre del dia" error={journal.error} onRetry={journal.reload} onClose={onClose} />;
  }
  return <Checkin session={session} catalog={catalog} date={date} existing={journal.data} onClose={onClose}
    onSaved={() => onChanged("Registre desat.")} onDeleted={() => onChanged("Registre suprimit.")} />;
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [onboarding, setOnboarding] = useState(false);
  const latest = useRef<AbortController>(null);
  const lastSession = useRef<Session | null>(null);
  const updates = useRef<BroadcastChannel>(null);

  const load = useCallback(async () => {
    latest.current?.abort();
    const controller = new AbortController();
    latest.current = controller;
    setState("loading");
    try {
      const current = await api<Session>("/auth/session", { signal: controller.signal });
      if (controller.signal.aborted) return;
      lastSession.current = current;
      setSession(current);
      setState("ready");
    } catch (failure) {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && failure.status === 401) {
        lastSession.current = null;
        setSession(null);
        setOnboarding(false);
        setState("ready");
      } else {
        setError(errorMessage(failure));
        setState("error");
      }
    }
  }, []);

  const change = useCallback((next: Session | null) => {
    latest.current?.abort();
    const previous = lastSession.current;
    lastSession.current = next;
    setSession(next);
    setState("ready");
    if (!next) setOnboarding(false);
    if (next?.user.id !== previous?.user.id ||
        next?.consents.health !== previous?.consents.health ||
        next?.consents.weather !== previous?.consents.weather) {
      updates.current?.postMessage(null);
    }
  }, []);

  useEffect(() => {
    void load();
    const expire = () => change(null);
    const refresh = () => void load();
    const restore = (event: PageTransitionEvent) => { if (event.persisted) refresh(); };
    const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("dema-session") : null;
    updates.current = channel;
    channel?.addEventListener("message", refresh);
    window.addEventListener(sessionExpiredEvent, expire);
    window.addEventListener("pageshow", restore);
    return () => {
      latest.current?.abort();
      channel?.close();
      window.removeEventListener(sessionExpiredEvent, expire);
      window.removeEventListener("pageshow", restore);
    };
  }, [change, load]);

  if (state === "loading") return <Loading label="Obrint Demà, millor…" />;
  if (state === "error") return <main className="welcome"><ErrorState message={error} onRetry={load} /></main>;
  if (!session) {
    return <Welcome onSession={(next, fresh) => { change(next); setOnboarding(Boolean(fresh)); }} />;
  }
  if (onboarding || (!session.profile.complete && session.consents.health)) {
    return <Onboarding session={session} onSession={change} onDone={() => setOnboarding(false)} />;
  }
  // A new key drops every cached private state when the account or the health consent changes.
  return <Private key={`${session.user.id}:${session.consents.health}`} session={session} onSession={change} />;
}

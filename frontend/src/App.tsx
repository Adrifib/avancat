import { BookHeart, House, MessagesSquare, UserRound, WalletCards } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ApiError, UNAUTHORIZED_EVENT, api, errorMessage } from "./api";
import Costs from "./features/costs/Costs";
import { ForumScreen } from "./features/forum/ForumScreen";
import Profile from "./features/profile/Profile";
import Checkin from "./screens/Checkin";
import Diary from "./screens/Diary";
import Episodes from "./screens/Episodes";
import Onboarding from "./screens/Onboarding";
import Today from "./screens/Today";
import Welcome from "./screens/Welcome";
import { refreshHomeWidget } from "./widgetBridge";
import type { CatalogItem, Daily, Journal, Session } from "./types";
import { Button, ErrorState, Loading } from "./ui";
import { useDialog } from "./ui/useDialog";

type Tab = "avui" | "diari" | "costs" | "forum" | "perfil";
type Overlay = { kind: "checkin"; date: string; entry: Daily | null } | { kind: "episodes"; crisis: boolean } | null;

const TABS: { id: Tab; label: string; icon: LucideIcon; testId: string }[] = [
  { id: "avui", label: "Avui", icon: House, testId: "nav-avui" },
  { id: "diari", label: "Diari", icon: BookHeart, testId: "nav-diari" },
  { id: "costs", label: "Cost ocult", icon: WalletCards, testId: "nav-costs" },
  { id: "forum", label: "Fòrum", icon: MessagesSquare, testId: "nav-forum" },
  { id: "perfil", label: "Perfil", icon: UserRound, testId: "nav-perfil" },
];

function Private({ session, onSession }: { session: Session; onSession: (session: Session | null) => void }) {
  const health = session.consents.health;
  const [tab, setTab] = useState<Tab>(health ? "avui" : "perfil");
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [todayEntry, setTodayEntry] = useState<Daily | null>(null);
  const [streak, setStreak] = useState<number | null>(null);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const loadBasics = useCallback(async () => {
    if (!health) return;
    setError(null);
    try {
      const [items, journal] = await Promise.all([api<CatalogItem[]>("/catalog"), api<Journal>("/daily")]);
      setCatalog(items);
      setTodayEntry(journal.entries.find((entry) => entry.date === session.today) ?? null);
      setStreak(journal.streak.current);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) onSession(null);
      else setError(errorMessage(failure));
    }
  }, [health, session.today, onSession]);

  useEffect(() => { void loadBasics(); }, [loadBasics, version]);

  // El widget de la pantalla d'inici (pop amb la ratxa) es refresca quan canvia la ratxa o el registre d'avui.
  const doneToday = !!todayEntry?.complete;
  useEffect(() => {
    if (streak != null) refreshHomeWidget(streak, doneToday, session.today);
  }, [streak, doneToday, session.today]);

  // El fòrum no fa servir dades de salut: es manté encara que es retiri aquest permís.
  const tabs = health ? TABS : TABS.filter((item) => item.id === "perfil" || item.id === "forum");
  const active = health || tab === "forum" ? tab : "perfil";

  return (
    <div className="app">
      <main className="content" id="contingut">
        {!health && (
          <p className="banner" role="status">Has retirat el permís de salut. El diari, la predicció i el cost ocult estan bloquejats; pots reactivar-lo a Perfil.</p>
        )}
        {error && <ErrorState message={error} onRetry={loadBasics} />}
        {active === "avui" && (
          <Today session={session} catalog={catalog} streak={streak} entryToday={todayEntry}
            onSaved={(entry) => { setTodayEntry(entry); void api<Journal>("/daily").then((journal) => setStreak(journal.streak.current)).catch(() => undefined); }}
            onEpisodes={(crisis = false) => setOverlay({ kind: "episodes", crisis })}
            onDiary={() => setTab("diari")} />
        )}
        {active === "diari" && (
          <Diary catalog={catalog} version={version} today={session.today} onEdit={(date, entry) => setOverlay({ kind: "checkin", date, entry })} />
        )}
        {active === "costs" && <Costs />}
        {active === "forum" && <ForumScreen />}
        {active === "perfil" && <Profile session={session} onSessionChange={onSession} />}
      </main>

      {overlay?.kind === "checkin" && (
        catalog.length ? (
          <Checkin session={session} catalog={catalog} date={overlay.date} existing={overlay.entry}
            onClose={() => setOverlay(null)}
            onSaved={(entry) => {
              if (entry.date === session.today) setTodayEntry(entry);
              setOverlay(null);
              void api<Journal>("/daily").then((journal) => setStreak(journal.streak.current)).catch(() => undefined);
              setVersion((value) => value + 1);
            }} />
        ) : (
          <PendingSheet error={error} onRetry={loadBasics} onClose={() => setOverlay(null)} />
        )
      )}
      {overlay?.kind === "episodes" && <Episodes catalog={catalog} crisis={overlay.crisis} onClose={() => { setOverlay(null); setVersion((value) => value + 1); }} />}

      <nav className="tabbar" aria-label="Seccions">
        {tabs.map((item) => (
          <button key={item.id} type="button" data-testid={item.testId} aria-current={active === item.id ? "page" : undefined}
            className={active === item.id ? "tab tab-on" : "tab"} onClick={() => { setOverlay(null); setTab(item.id); }}>
            <span aria-hidden="true" className="tab-icon"><item.icon size={22} strokeWidth={active === item.id ? 2.4 : 2} /></span>
            <span>{item.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [onboarding, setOnboarding] = useState(false);

  const load = useCallback(async () => {
    setState("loading");
    try {
      setSession(await api<Session>("/auth/session"));
      setState("ready");
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) {
        setSession(null);
        setState("ready");
      } else {
        setError(errorMessage(failure));
        setState("error");
      }
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const expired = () => { setSession(null); setOnboarding(false); };
    window.addEventListener(UNAUTHORIZED_EVENT, expired);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, expired);
  }, []);

  const change = useCallback((next: Session | null) => {
    setSession(next);
    if (!next) setOnboarding(false);
  }, []);

  if (state === "loading") return <Loading label="Obrint Demà, millor…" />;
  if (state === "error") return <main className="welcome"><ErrorState message={error} onRetry={load} /></main>;
  if (!session) {
    return <Welcome onSession={(next, fresh) => { setSession(next); setOnboarding(Boolean(fresh)); }} />;
  }
  if (onboarding || (!session.profile.complete && session.consents.health)) {
    return <Onboarding session={session} onSession={setSession} onDone={() => setOnboarding(false)} />;
  }
  // A new key drops every cached private state when the account or the health consent changes.
  return <Private key={`${session.user.id}:${session.consents.health}`} session={session} onSession={change} />;
}

/** Modal shown while the check-in catalogue is still loading (or failed to load). */
function PendingSheet({ error, onRetry, onClose }: { error: string | null; onRetry: () => void; onClose: () => void }) {
  const dialog = useDialog<HTMLDivElement>(onClose);
  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="pending-sheet-title" ref={dialog}>
      <div className="sheet-body stack">
        <h2 id="pending-sheet-title" tabIndex={-1}>Registre</h2>
        {error ? <ErrorState message={error} onRetry={onRetry} /> : <Loading />}
        <Button variant="ghost" onClick={onClose}>Tanca</Button>
      </div>
    </div>
  );
}

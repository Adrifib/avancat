import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, errorMessage } from "../../api";

/** Xat en directe: interval entre lectures, marge enrere del cursor i mida de pàgina del servidor. */
const LIVE_MS = 1_500;
const LIVE_OVERLAP_MS = 5_000;
const LIVE_PAGE = 200;

type Timed = { id: string; created_at: string };
type Thread<T> = { path: string; list: T[] | null; error: string };
const stamp = (value: string) => Date.parse(value) || 0;
const byTime = (a: Timed, b: Timed) => stamp(a.created_at) - stamp(b.created_at) || a.id.localeCompare(b.id);

/** Uneix per id (sense duplicats) i ordena per data: l'ordre d'arribada no importa. */
function mergeMessages<T extends Timed>(current: T[] | null, incoming: T[]): T[] {
  if (!current) return [...new Map(incoming.map((item) => [item.id, item])).values()].sort(byTime);
  const known = new Set(current.map(({ id }) => id));
  const fresh = incoming.filter(({ id }) => !known.has(id));
  return fresh.length ? [...current, ...fresh].sort(byTime) : current;
}

/**
 * Xat en directe sense push (fitxa del pacient i web professional): lectura incremental cada ~1,5 s (cadena de
 * timeouts, mai dues peticions alhora), immediata en tornar el focus o la connexió, aturada si la pestanya està
 * amagada, en tancar o en perdre l'accés. El cursor només avança amb el que retorna la lectura (mai amb un
 * enviament) i es demana amb un marge enrere: els duplicats es descarten per id, així dos missatges simultanis
 * no es perden.
 */
export function useLiveMessages<T extends Timed>(path: string, onLost?: () => void) {
  const [thread, setThread] = useState<Thread<T> | null>(null);
  const lost = useRef(onLost);
  const poke = useRef<() => void>(() => undefined);
  useEffect(() => { lost.current = onLost; }, [onLost]);

  useEffect(() => {
    let alive = true;
    let cursor: number | null = null;
    let inFlight: AbortController | null = null;
    let again = false;
    let timer: number | undefined;
    const update = (change: (current: Thread<T> | null) => Thread<T>) =>
      setThread((current) => change(current?.path === path ? current : null));
    const schedule = (delay: number) => {
      window.clearTimeout(timer);
      if (alive) timer = window.setTimeout(() => void tick(), delay);
    };

    async function tick() {
      if (!alive) return;
      if (inFlight) { again = true; return; }
      if (document.hidden) return; // es reprèn amb visibilitychange
      const controller = new AbortController();
      inFlight = controller;
      again = false;
      let more = false;
      try {
        const after = cursor === null ? "" : `?after=${encodeURIComponent(new Date(cursor - LIVE_OVERLAP_MS).toISOString())}`;
        const incoming = await api<T[]>(`${path}${after}`, { signal: controller.signal });
        if (!alive) return;
        const before = cursor;
        for (const item of incoming) cursor = Math.max(cursor ?? 0, stamp(item.created_at));
        more = incoming.length >= LIVE_PAGE && cursor !== before;
        update((current) => ({ path, list: mergeMessages(current?.list ?? null, incoming), error: "" }));
      } catch (failure) {
        if (!alive) return;
        // Sense accés (relació revocada o inexistent): es treu el fil i no es torna a preguntar.
        if (failure instanceof ApiError && [403, 404, 409].includes(failure.status)) {
          alive = false;
          update(() => ({ path, list: null, error: errorMessage(failure) }));
          lost.current?.();
          return;
        }
        update((current) => ({ path, list: current?.list ?? null, error: errorMessage(failure) }));
      } finally {
        if (inFlight === controller) inFlight = null;
      }
      schedule(again || more ? 0 : LIVE_MS);
    }

    const now = () => {
      if (!alive || document.hidden) return;
      window.clearTimeout(timer);
      void tick();
    };
    poke.current = now;
    document.addEventListener("visibilitychange", now);
    window.addEventListener("focus", now);
    window.addEventListener("online", now);
    void tick();
    return () => {
      alive = false;
      window.clearTimeout(timer);
      inFlight?.abort();
      document.removeEventListener("visibilitychange", now);
      window.removeEventListener("focus", now);
      window.removeEventListener("online", now);
      poke.current = () => undefined;
    };
  }, [path]);

  const current = thread?.path === path ? thread : null;
  const add = useCallback((item: T) => {
    setThread((state) => {
      const mine = state?.path === path ? state : null;
      return { path, list: mergeMessages(mine?.list ?? null, [item]), error: "" };
    });
  }, [path]);
  const fail = useCallback((text: string) => {
    setThread((state) => ({ path, list: state?.path === path ? state.list : null, error: text }));
  }, [path]);
  const retry = useCallback(() => poke.current(), []);
  return { messages: current?.list ?? null, error: current?.error ?? "", add, fail, retry };
}

import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "../api";

export function useLoad<T>(load: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const active = useRef(0);

  const reload = useCallback(async () => {
    const ticket = ++active.current;
    setLoading(true);
    setError(null);
    try {
      const value = await load();
      if (ticket === active.current) setData(value);
    } catch (failure) {
      if (ticket === active.current) setError(errorMessage(failure));
    } finally {
      if (ticket === active.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    void reload();
    return () => { active.current++; };
  }, [reload]);

  return { data, error, loading, reload, setData };
}

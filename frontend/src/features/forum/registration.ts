import { useEffect, useState } from "react";
import { ApiError } from "../../api";
import type { Session, UsernameCheck, UsernameCode } from "../../types";

const USERNAME_MESSAGES: Record<UsernameCode, string> = {
  format: "Fes servir de 3 a 20 lletres de la A a la Z, xifres, punts o guions baixos. Comença amb una lletra i evita dos punts o dos guions baixos seguits o acabar-hi.",
  reserved: "Aquest nom d’usuari està reservat.",
  identifier: "Tria un nom d’usuari que no sigui un DNI, un NIE ni un identificador d’accés.",
  taken: "Aquest nom d’usuari ja està en ús.",
};

function message(code: UsernameCode | null | undefined, detail: unknown, fallback: string) {
  if (code && Object.hasOwn(USERNAME_MESSAGES, code)) return USERNAME_MESSAGES[code];
  return typeof detail === "string" ? detail : fallback;
}

// These routes are used before there is a session. Keep the error code from
// registration and let a failed availability check leave the form usable.
export async function register(input: { alias: string; name: string; password: string; username?: string }) {
  const response = await fetch("/api/v1/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    credentials: "same-origin",
    cache: "no-store",
  }).catch(() => {
    throw new Error("No s’ha pogut connectar. Comprova la connexió i torna-ho a provar.");
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new ApiError(message(body?.code, body?.detail, "Revisa els camps i torna-ho a provar."), response.status);
  }
  return response.json() as Promise<Session>;
}

export function useUsernameCheck(username: string) {
  const [result, setResult] = useState<{ username: string; text: string; invalid: boolean } | null>(null);

  useEffect(() => {
    if (!username) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const query = new URLSearchParams({ username });
        const response = await fetch(`/api/v1/community/username-check?${query}`, {
          signal: controller.signal, credentials: "same-origin", cache: "no-store",
        });
        if (!response.ok) throw new Error();
        const check: UsernameCheck = await response.json();
        if (!controller.signal.aborted) {
          setResult({
            username,
            text: check.available ? "Nom d’usuari disponible." : message(check.code, check.detail, "Nom d’usuari no disponible."),
            invalid: !check.available,
          });
        }
      } catch {
        if (!controller.signal.aborted) {
          setResult({ username, text: "Comprovarem el nom d’usuari quan creïs el compte.", invalid: false });
        }
      }
    }, 350);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [username]);

  return username && result?.username === username ? result : null;
}

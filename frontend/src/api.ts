export class ApiError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
  }
}

export const sessionExpiredEvent = "dema-session-expired";

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, { ...options, headers, credentials: "same-origin", cache: "no-store" });
  } catch {
    throw new Error("No s’ha pogut connectar. Comprova la connexió i torna-ho a provar.");
  }
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith("/auth/") && !options.signal?.aborted) {
      window.dispatchEvent(new Event(sessionExpiredEvent));
    }
    const body = await response.json().catch(() => null);
    const fallback = response.status === 422 ? "Revisa els camps i torna-ho a provar." : "No s’ha pogut completar l’acció.";
    throw new ApiError(typeof body?.detail === "string" ? body.detail : fallback, response.status);
  }
  return response.status === 204 ? undefined as T : response.json();
}

export function write<T>(path: string, body: unknown, method = "PUT") {
  return api<T>(path, { method, body: JSON.stringify(body) });
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "S’ha produït un error.";
}

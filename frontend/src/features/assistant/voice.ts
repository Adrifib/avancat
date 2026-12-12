/**
 * Voice adapter over the Web Speech API. It only starts on an explicit action, can be stopped or
 * cancelled, and returns text for the person to review. It never records or keeps audio, and the
 * transcript only lives in the component state until the person applies or cancels.
 *
 * Privacy: plain `SpeechRecognition` in Chrome may send audio to a remote service. When the browser
 * offers on-device recognition (`SpeechRecognition.available({ langs, processLocally: true })`),
 * we use it with `processLocally = true`. Otherwise dictation is "remote" and the UI asks for an
 * explicit acknowledgement first (demo data only). Typing always works.
 *
 * No runtime imports, so it runs under `node --experimental-strip-types` with a fake window.
 */

export type VoiceLang = "ca-ES" | "es-ES";
export type VoiceRoute = "local" | "remote" | "unsupported";
export type VoiceError = "denied" | "unsupported" | "network" | "no-speech" | "language" | "other";

type RecognitionLike = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  processLocally?: boolean;
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};
type RecognitionClass = (new () => RecognitionLike) & {
  available?: (options: { langs: string[]; processLocally: boolean }) => Promise<string>;
};
type SpeechPort = {
  onmessage: ((event: { data: string }) => void) | null;
  postMessage(lang: VoiceLang): void;
};
type Host = { DemaSpeech?: SpeechPort; SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass };

function recognitionClass(host: Host | undefined): RecognitionClass | null {
  return host?.SpeechRecognition ?? host?.webkitSpeechRecognition ?? null;
}

const defaultHost = (): Host | undefined => (typeof window === "undefined" ? undefined : (window as unknown as Host));

/** Synchronous presence check: no engine calls, safe to run when the panel opens. */
export function hasSpeech(host: Host | undefined = defaultHost()): boolean {
  return !!host?.DemaSpeech || recognitionClass(host) != null;
}

/** Which route dictation would take for this language. Never throws. */
export async function voiceRoute(lang: VoiceLang, host: Host | undefined = defaultHost()): Promise<VoiceRoute> {
  if (host?.DemaSpeech) return "remote"; // El servei del sistema pot utilitzar la xarxa.
  const Recognition = recognitionClass(host);
  if (!Recognition) return "unsupported";
  if (typeof Recognition.available !== "function") return "remote";
  try {
    const status = await Recognition.available({ langs: [lang], processLocally: true });
    return status === "available" ? "local" : "remote";
  } catch {
    return "remote";
  }
}

export function errorKind(code: string): VoiceError {
  if (code === "not-allowed" || code === "service-not-allowed") return "denied";
  if (code === "network") return "network";
  if (code === "no-speech" || code === "aborted") return "no-speech";
  if (code === "language-not-supported") return "language";
  return "other";
}

export type Dictation = { stop(): void; cancel(): void };

/**
 * Starts dictation. `onText` receives the full text heard so far (final + interim). `onEnd` fires
 * once, after stop, cancel, silence or error. Cancel discards: `onText` is not called again.
 */
export function startDictation(options: {
  lang: VoiceLang;
  route: Exclude<VoiceRoute, "unsupported">;
  onText: (text: string) => void;
  onError: (error: VoiceError) => void;
  onEnd: () => void;
  host?: Host;
}): Dictation | null {
  const host = options.host ?? defaultHost();
  const speech = host?.DemaSpeech;
  if (speech && options.route === "remote") {
    let ended = false;
    const finish = () => {
      if (ended) return;
      ended = true;
      speech.onmessage = null;
      options.onEnd();
    };
    speech.onmessage = ({ data }) => {
      if (ended) return;
      if (data.trim()) options.onText(data.trim());
      else options.onError("no-speech");
      finish();
    };
    try {
      speech.postMessage(options.lang);
    } catch {
      options.onError("unsupported");
      finish();
      return null;
    }
    return { stop: finish, cancel: finish };
  }
  const Recognition = recognitionClass(host);
  if (!Recognition) {
    options.onError("unsupported");
    options.onEnd();
    return null;
  }
  const recognition = new Recognition();
  recognition.lang = options.lang;
  recognition.interimResults = true;
  recognition.continuous = true;
  if (options.route === "local") recognition.processLocally = true;
  let finalText = "";
  let cancelled = false;
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    options.onEnd();
  };
  recognition.onresult = (event) => {
    if (cancelled || ended) return;
    let interim = "";
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const result = event.results[index];
      if (result.isFinal) finalText += `${result[0].transcript} `;
      else interim += result[0].transcript;
    }
    options.onText(`${finalText}${interim}`.trim());
  };
  recognition.onerror = (event) => {
    if (!cancelled && !ended) options.onError(errorKind(event.error));
    end();
  };
  recognition.onend = end;
  try {
    recognition.start();
  } catch {
    options.onError("other");
    end();
    return null;
  }
  return {
    stop: () => { if (!ended) recognition.stop(); },
    cancel: () => {
      if (ended) return;
      cancelled = true;
      recognition.abort();
      end();
    },
  };
}

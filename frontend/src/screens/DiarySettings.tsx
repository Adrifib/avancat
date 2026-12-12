import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { errorMessage, write } from "../api";
import type { CatalogItem, Session } from "../types";
import { Button, Dialog, ErrorState, Field } from "../ui";

export default function DiarySettings({ session, catalog, onClose, onSaved }: {
  session: Session; catalog: CatalogItem[]; onClose: () => void; onSaved: (session: Session) => void;
}) {
  const [favorites, setFavorites] = useState(session.profile.favorites ?? []);
  const [baseline, setBaseline] = useState(session.profile.baseline ?? {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);
  const symptoms = catalog.filter(item => item.category === "symptom" && item.id !== "fatigue");
  const fields = ["fatigue", "sleep_quality", "activity", "stress", ...favorites];

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      onSaved(await write<Session>("/profile", { ...session.profile, favorites, baseline }));
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog labelledBy="diary-settings-title" onClose={() => { if (!sending.current) onClose(); }}>
      <form className="sheet-body stack" onSubmit={submit}>
        <header className="sheet-head">
          <h2 id="diary-settings-title">Personalitza el diari</h2>
          <Button variant="ghost" disabled={busy} onClick={onClose}>Tanca</Button>
        </header>
        <fieldset className="choice" disabled={busy}>
          <legend>Fins a dos símptomes favorits</legend>
          <div className="chips">
            {symptoms.map(item => {
              const selected = favorites.includes(item.id);
              return (
                <button key={item.id} type="button" className={selected ? "chip chip-on" : "chip"} aria-pressed={selected}
                  disabled={!selected && favorites.length >= 2}
                  onClick={() => setFavorites(current => selected ? current.filter(id => id !== item.id) : [...current, item.id])}>
                  {item.label}
                </button>
              );
            })}
          </div>
        </fieldset>
        <fieldset className="choice stack" disabled={busy}>
          <legend>Els teus valors habituals</legend>
          {catalog.filter(item => fields.includes(item.id)).map(item => (
            <Field label={item.label} htmlFor={`baseline-${item.id}`} key={item.id}>
              <select id={`baseline-${item.id}`} value={baseline[item.id] ?? ""}
                onChange={event => {
                  const value = event.target.value;
                  setBaseline(current => ({ ...current, [item.id]: value === "" ? null : Number(value) }));
                }}>
                <option value="">Sense resposta</option>
                {item.options.map((option, value) => <option key={value} value={value}>{value} · {option}</option>)}
              </select>
            </Field>
          ))}
        </fieldset>
        {error && <ErrorState message={error} />}
        <Button type="submit" disabled={busy}>{busy ? "Desant…" : "Desa les preferències del diari"}</Button>
      </form>
    </Dialog>
  );
}

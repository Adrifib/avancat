import { Camera, Trash2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import { api, errorMessage, write } from "../../api";
import type { Me } from "../../types";
import { Button, ErrorState } from "../../ui";
import Avatar from "./Avatar";

const SIZE = 256;

/** Retalla la imatge en quadrat al centre i la redueix a 256 px (JPEG) abans d'enviar-la. */
async function prepare(file: File) {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("No s’ha pogut processar la imatge.");
  context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, SIZE, SIZE);
  bitmap.close();
  return canvas.toDataURL("image/jpeg", 0.85);
}

export default function AvatarPicker({ account, onSaved }: { account: Me; onSaved: (account: Me) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  if (!account.username) return null;

  async function upload(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (!file.type.startsWith("image/")) throw new Error("Tria una imatge (JPG, PNG o WebP).");
      onSaved(await write<Me>("/community/me/avatar", { image: await prepare(file) }));
      setNotice("Foto de perfil desada.");
    } catch (failure) {
      setError(failure instanceof Error && !("status" in failure) ? failure.message : errorMessage(failure));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  async function remove() {
    setBusy(true);
    setError("");
    try {
      onSaved(await api<Me>("/community/me/avatar", { method: "DELETE" }));
      setNotice("Foto de perfil eliminada. Es mostra l’avatar generat.");
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="avatar-picker" data-testid="avatar-picker">
      <Avatar username={account.username} avatar={account.avatar} size={72} />
      <div className="stack" style={{ gap: ".4rem" }}>
        <strong>Foto de perfil</strong>
        <p className="note" style={{ margin: 0 }}>Es veu al fòrum i als xats. Si no en poses cap, es mostra un avatar amb les teves inicials. No hi posis dades personals.</p>
        <div className="row">
          <label className="btn btn-secondary" htmlFor={id} aria-disabled={busy}>
            <Camera size={18} aria-hidden="true" />{account.avatar ? "Canvia la foto" : "Puja una foto"}
          </label>
          <input id={id} ref={input} className="sr-only" type="file" accept="image/png,image/jpeg,image/webp" disabled={busy}
            data-testid="avatar-input" onChange={(event) => void upload(event.target.files?.[0])} />
          <label className="btn btn-secondary" htmlFor={id + "-camera"} aria-disabled={busy}>
            <Camera size={18} aria-hidden="true" />Fes una foto
          </label>
          <input id={id + "-camera"} className="sr-only" type="file" accept="image/*" capture="user"
            disabled={busy} data-testid="avatar-camera" onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              void upload(file);
            }} />
          {account.avatar && <Button variant="ghost" disabled={busy} onClick={() => void remove()}><Trash2 size={16} aria-hidden="true" />Treu-la</Button>}
        </div>
        <p role="status" className={notice ? "note" : "sr-only"} style={{ margin: 0 }}>{notice}</p>
        {error && <ErrorState message={error} />}
      </div>
    </div>
  );
}

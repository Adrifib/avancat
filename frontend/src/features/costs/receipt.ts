// Foto del tiquet: es redueix al navegador (màxim 1600 px, JPEG) abans d'enviar-la,
// perquè una foto de mòbil de 5-10 MB passi a uns 200-400 kB.

const MAX_SIDE = 1600;

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error("No s’ha pogut llegir la imatge del tiquet.")); };
    image.src = url;
  });
}

/** Retorna la imatge en base64 (sense el prefix `data:`), a punt per a `PUT /expenses/{id}/receipt`. */
export async function receiptToBase64(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("El tiquet ha de ser una foto o una imatge.");
  const image = await loadImage(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("No s’ha pogut preparar la imatge del tiquet.");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
  return dataUrl.slice(dataUrl.indexOf(",") + 1);
}

export function receiptUrl(expenseId: string, version: string): string {
  return `/api/v1/expenses/${encodeURIComponent(expenseId)}/receipt?v=${encodeURIComponent(version)}`;
}

// Tiquets i justificants: les fotos es redueixen al navegador (màxim 1600 px, JPEG) abans d'enviar-les,
// perquè una foto de mòbil de 5-10 MB passi a uns 200-400 kB. Els PDF s'envien tal qual (màxim 5 MB).

const MAX_SIDE = 1600;
const MAX_PDF_BYTES = 5 * 1024 * 1024;

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error("No s’ha pogut llegir la imatge.")); };
    image.src = url;
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function isPdf(file: File): boolean {
  return file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
}

/** Retorna el fitxer en base64 (sense el prefix `data:`), a punt per a l'API. */
export async function fileToBase64(file: File): Promise<string> {
  if (isPdf(file)) {
    if (file.size > MAX_PDF_BYTES) throw new Error("El PDF és massa gran (màxim 5 MB).");
    return bytesToBase64(new Uint8Array(await file.arrayBuffer()));
  }
  if (!file.type.startsWith("image/")) throw new Error("Ha de ser una imatge o un PDF.");
  const image = await loadImage(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("No s’ha pogut preparar la imatge.");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
  return dataUrl.slice(dataUrl.indexOf(",") + 1);
}

export function fileUrl(path: string, version: string): string {
  return `/api/v1${path}?v=${encodeURIComponent(version)}`;
}

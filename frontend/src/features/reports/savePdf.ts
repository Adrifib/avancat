import { Capacitor, registerPlugin } from "@capacitor/core";

const reports = registerPlugin<{
  present(input: { action: "open" | "save"; name: string; data: string }): Promise<{ status: string }>;
}>("ReportFiles");

export const nativeReports = () => Capacitor.getPlatform() === "android";

export async function savePdf(blob: Blob, name: string, action: "open" | "save" = "save") {
  if (blob.type.split(";")[0] !== "application/pdf" || await blob.slice(0, 5).text() !== "%PDF-") {
    throw new Error("not-pdf");
  }
  if (nativeReports()) {
    if (!Capacitor.isPluginAvailable("ReportFiles")) throw new Error("update-required");
    if (blob.size > 12 * 1024 * 1024) throw new Error("pdf-too-large");
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error);
      reader.onload = () => resolve(String(reader.result).split(",")[1]);
      reader.readAsDataURL(blob);
    });
    await reports.present({ action, name, data });
    return;
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// Només per a un servidor de prova local amb base de dades temporal.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const origin = new URL(process.env.DEMA_E2E_URL || "http://127.0.0.1:8000");
assert(["localhost", "127.0.0.1"].includes(origin.hostname));
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
  const byId = (id) => page.getByTestId(id);
  page.setDefaultTimeout(9000);
  await page.goto(origin.href);
  await byId("welcome-demo").click();
  await byId("nav-perfil").or(byId("nav-menu")).first().waitFor();
  if (!await byId("nav-perfil").isVisible()) await byId("nav-menu").click();
  await byId("nav-perfil").click();
  const camera = byId("avatar-camera");
  assert.equal(await camera.getAttribute("capture"), "user");
  assert.equal(await camera.getAttribute("accept"), "image/*");
  assert.equal(await byId("avatar-input").getAttribute("capture"), null);
  const image = await page.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1]);
  const photo = { name: "prova.png", mimeType: "image/png", buffer: Buffer.from(image, "base64") };
  await camera.setInputFiles([]);
  await camera.setInputFiles(photo);
  await byId("avatar-picker").getByText("Foto de perfil desada.", { exact: true }).waitFor();
  await byId("avatar-picker").locator("img.avatar").waitFor();
  assert.equal(await camera.inputValue(), "");
  const gallery = byId("avatar-input");
  await gallery.setInputFiles([]);
  const [upload] = await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/community/me/avatar") && response.request().method() === "PUT"),
    gallery.setInputFiles(photo),
  ]);
  assert.equal(upload.status(), 200);
  await byId("avatar-picker").getByText("Foto de perfil desada.", { exact: true }).waitFor();
  assert.equal(await gallery.inputValue(), "");
  console.log("✓ Galeria, cancel·lació i reintent amb imatge simulada");
  console.log("✓ Selector de càmera, cancel·lació i reintent amb imatge simulada");
} finally {
  await browser.close();
}

// From frontend: npm run build && node tests/brand.mjs
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { preview } from "vite";

const server = await preview({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  preview: { host: "127.0.0.1", port: 0 },
  plugins: [{
    name: "brand-fixtures",
    configurePreviewServer(app) {
      app.middlewares.use("/api", (req, res) => {
        res.writeHead(req.url === "/brand-probe" ? 200 : 401, {
          "Content-Type": "application/json", "Cache-Control": "no-store",
        });
        res.end('{"fixture":"synthetic-only"}');
      });
      app.middlewares.use("/legacy", (_, res) => {
        res.setHeader("Content-Type", "text/html");
        res.end("<title>Legacy fixture</title>");
      });
    },
  }],
});
const origin = "http://127.0.0.1:" + server.httpServer.address().port;
let context;
try {
  for (const width of [360, 1366]) {
    context = await chromium.launchPersistentContext('', { channel: process.env.BRAND_BROWSER || 'chrome', viewport: { width, height: 800 }, isMobile: width < 600 });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(origin + "/legacy");
    // Run the previous shell version and seed stale public responses.
    await page.evaluate(async () => {
      await navigator.serviceWorker.register("/sw.js?v=legacy");
      await navigator.serviceWorker.ready;
      const cache = await caches.open("dema-shell-legacy");
      for (const path of ["/manifest.webmanifest", "/icon-192.png", "/icon-512.png"]) {
        await cache.put(path, new Response("legacy"));
      }
    });
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    assert.equal(await page.evaluate(() => fetch("/icon-192.png").then(r => r.text())), "legacy");

    for (const path of ["/", "/pro/"]) {
      await page.goto(origin + path);
      if (path === "/") {
        await page.evaluate(() => fetch("/api/brand-probe").then(r => r.json()));
      }
      for (const reload of [false, true]) {
        if (reload) await page.reload();
        const mark = page.locator(".brand-mark:visible, .pro-mark:visible");
        await mark.first().waitFor();
        assert.equal(await mark.count(), 1);
        assert.equal(await mark.locator("svg:visible").count(), 0);
        const logo = mark.locator("img");
        assert.equal(await logo.count(), 1);
        await logo.evaluate(img => img.decode());
        const box = await logo.boundingBox();
        assert.ok(box.width >= 34 && box.width === box.height && box.x >= 0 && box.x + box.width <= width);
        assert.equal(await logo.evaluate(img => img.naturalWidth), 512);
        assert.equal(await mark.evaluate(el => getComputedStyle(el).backgroundImage), "none");
        assert.equal(await page.locator('meta[name="theme-color"]').getAttribute("content"), "#1d3f64");
        const icons = await page.evaluate(async () => {
          const links = ["icon", "apple-touch-icon"].map(rel => document.querySelector('link[rel="' + rel + '"]').href);
          const manifest = document.querySelector('link[rel="manifest"]');
          const data = manifest ? await (await fetch(manifest.href)).json() : null;
          return { links, data };
        });
        const sources = [...icons.links, "/logo.png"];
        if (path === "/") {
          assert.equal(icons.data.id, "/");
          assert.equal(icons.data.display, "standalone");
          assert.equal(icons.data.start_url, "/");
          assert.deepEqual(icons.data.icons.map(i => [i.sizes, i.purpose]),
            [["192x192", "any"], ["512x512", "any"], ["512x512", "maskable"]]);
          sources.push(...icons.data.icons.map(i => i.src));
        }
        const metrics = await page.evaluate(async urls => Promise.all(urls.map(async src => {
          const img = new Image();
          img.src = src;
          await img.decode();
          const n = img.width;
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = n;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0);
          const pixels = ctx.getImageData(0, 0, n, n).data;
          let light = 0, dark = 0, radius = 0, min = 1, max = 0;
          for (let i = 0; i < n * n; i++) {
            const r = pixels[i*4], g = pixels[i*4+1], b = pixels[i*4+2];
            const linear = [r,g,b].map(c => c <= 10 ? c/3294.6 : ((c/255 + .055)/1.055)**2.4);
            const luminance = .2126*linear[0] + .7152*linear[1] + .0722*linear[2];
            min = Math.min(min, luminance);
            max = Math.max(max, luminance);
            if (r > 170 && g > 170 && b > 170) {
              light++;
              radius = Math.max(radius, Math.hypot(i % n + .5 - n/2, Math.floor(i/n) + .5 - n/2) / n);
            }
            if (r < 50 && g < 85 && b > 75 && b < 125) dark++;
          }
          return { n, h: img.height, contrast: (max+.05)/(min+.05), light: light / n**2, dark: dark / n**2, radius };
        })), sources);
        const sizes = path === "/" ? [48,192,512,192,512,512] : [48,192,512];
        metrics.forEach(({n,h,light,dark,radius},i) => {
          assert.ok(metrics[i].contrast >= 4.5, "Low icon contrast");
          assert.equal(n, sizes[i]);
          assert.equal(h, n);
          assert.ok(light > .02 && dark > .65, JSON.stringify(metrics[i]));
          if (i === 5) assert.ok(radius <= .4, "Maskable radius " + radius);
        });
      }
      console.log(width, path, "brand and reload OK");
      if (path === "/") {
        await page.waitForFunction(async () => !(await caches.has("dema-shell-legacy")));
        const cdp = await context.newCDPSession(page);
        const manifest = await cdp.send("Page.getAppManifest");
        assert.ok(manifest.url.includes("/manifest.webmanifest"));
        assert.deepEqual(manifest.errors.filter(e => e.critical), []);
        const { installabilityErrors } = await cdp.send("Page.getInstallabilityErrors");
        assert.deepEqual(installabilityErrors, []);
        const { primaryIcon } = await cdp.send("Page.getManifestIcons");
        assert.ok(primaryIcon, "Chrome did not select a primary icon");
        const difference = await page.evaluate(async png => {
          async function sample(src) {
            const img = new Image();
            img.src = src;
            await img.decode();
            const ctx = document.createElement("canvas").getContext("2d");
            ctx.imageSmoothingQuality = "high";
            ctx.drawImage(img, 0, 0, 64, 64);
            return ctx.getImageData(0, 0, 64, 64).data;
          }
          const reference = await sample("/logo.png");
          const selected = await sample("data:image/png;base64," + png);
          return reference.reduce((sum, v, i) => sum + Math.abs(v - selected[i]), 0) / selected.length;
        }, primaryIcon);
        assert.ok(difference < 10, "Primary icon mismatch: " + difference);
        console.log(width, "Chrome installability and primary icon OK");
      }
    }
    const keys = await page.evaluate(async () => {
      await fetch("/api/brand-probe").then(r => r.json());
      const urls = [];
      for (const name of await caches.keys()) {
        for (const r of await (await caches.open(name)).keys()) urls.push(new URL(r.url).pathname);
      }
      return urls;
    });
    assert.ok(keys.includes("/index.html"));
    assert.ok(keys.every(k => !k.startsWith("/api/") && !k.startsWith("/pro/")), keys.join(","));
    const offline = await page.evaluate(async () => {
      const missing = [];
      for (const url of ["/logo.png", "/icon-48.png?v=pop1", "/icon-maskable.png?v=pop1", "/manifest.webmanifest?v=pop1"]) {
        if (!await caches.match(url)) missing.push(url);
      }
      return missing;
    });
    if (offline.length) console.warn("Not precached by sw.js:", offline.join(", "));
    await context.close();
  }
} finally {
  await context?.close();
  await server.close();
}

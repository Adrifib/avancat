// Genera les tres il·lustracions del pop (mascota dels widgets) com a SVG.
// Ús: node scripts/octopus-art.mjs  → src/features/mascot/art/{normal,happy,sad}.svg
// El número de la ratxa NO forma part de l'art: el widget el dibuixa a sobre.
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const W = 400, H = 220, R = 30;
const OUT = fileURLToPath(new URL("../src/features/mascot/art/", import.meta.url));

// ---------- utilitats ----------
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const f = (n) => Math.round(n * 10) / 10;
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const mul = (a, k) => [a[0] * k, a[1] * k];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const len = (a) => Math.hypot(a[0], a[1]);
const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l]; };

// Corba de Catmull-Rom que passa pels punts donats, mostrejada finament.
function spline(points, per = 10) {
  const pts = [points[0], ...points, points[points.length - 1]];
  const out = [];
  for (let i = 1; i < pts.length - 2; i++) {
    const [p0, p1, p2, p3] = [pts[i - 1], pts[i], pts[i + 1], pts[i + 2]];
    for (let s = 0; s < per; s++) {
      const t = s / per, t2 = t * t, t3 = t2 * t;
      out.push([0, 1].map((k) => 0.5 * (2 * p1[k] + (-p0[k] + p2[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3)));
    }
  }
  out.push(points[points.length - 1]);
  return out;
}

// Camí suau tancat o obert a partir d'una llista de punts.
function smoothPath(pts, closed = false) {
  if (pts.length < 2) return "";
  let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
  const P = closed ? [pts[pts.length - 1], ...pts, pts[0], pts[1]] : [pts[0], ...pts, pts[pts.length - 1]];
  for (let i = 1; i < P.length - 2; i++) {
    const [p0, p1, p2, p3] = [P[i - 1], P[i], P[i + 1], P[i + 2]];
    const c1 = add(p1, mul(sub(p2, p0), 1 / 6));
    const c2 = sub(p2, mul(sub(p3, p1), 1 / 6));
    d += ` C${f(c1[0])} ${f(c1[1])} ${f(c2[0])} ${f(c2[1])} ${f(p2[0])} ${f(p2[1])}`;
  }
  return d + (closed ? " Z" : "");
}

// Línia central amb tangents, normals i longitud acumulada.
function frame(center) {
  const L = [0];
  for (let i = 1; i < center.length; i++) L.push(L[i - 1] + len(sub(center[i], center[i - 1])));
  return center.map((p, i) => {
    const a = center[Math.max(0, i - 1)], b = center[Math.min(center.length - 1, i + 1)];
    const t = norm(sub(b, a));
    return { p, t, n: [-t[1], t[0]], s: L[i], u: L[i] / L[L.length - 1] };
  });
}

// Un tentacle: contorn amb gruix decreixent, ombra, llum, ventre clar i ventoses.
function tentacle(points, { w0 = 26, w1 = 3, side = 1, pal, suckers = true, light = 1, flat = null }) {
  const fr = frame(spline(points));
  const width = (u) => w1 + (w0 - w1) * Math.pow(1 - u, 1.15);
  const edge = (k, from = -0.5, to = 0.5) => {
    const a = fr.map((q) => add(q.p, mul(q.n, width(q.u) * to * side)));
    const b = fr.map((q) => add(q.p, mul(q.n, width(q.u) * from * side))).reverse();
    return smoothPath([...a, ...b.slice(0)], true);
  };
  const tip = fr[fr.length - 1];
  let g = `<g>`;
  g += `<path d="${edge()}" fill="url(#body)"/>`;
  // Tip arrodonit.
  g += `<circle cx="${f(tip.p[0])}" cy="${f(tip.p[1])}" r="${f(w1 / 2)}" fill="${pal.mid}"/>`;
  // Ombra al costat del ventre i llum al costat de l'esquena.
  g += `<path d="${edge(0, 0.12, 0.5)}" fill="${pal.shade}" opacity=".45" filter="url(#soft)"/>`;
  g += `<path d="${edge(0, -0.42, -0.12)}" fill="${pal.light}" opacity="${0.32 * light}" filter="url(#soft)"/>`;
  if (suckers) {
    // Franja del ventre, més clara i rosada.
    g += `<path d="${edge(0, 0.2, 0.5)}" fill="${pal.belly}" opacity=".3" filter="url(#soft)"/>`;
    let next = 0.08 * fr[fr.length - 1].s;
    for (const q of fr) {
      if (q.s < next || q.u > 0.93) continue;
      const w = width(q.u), r = w * 0.2;
      if (r < 1.1) break;
      const c = add(q.p, mul(q.n, w * 0.36 * side));
      const ang = Math.atan2(q.t[1], q.t[0]) * 180 / Math.PI;
      const sq = flat && q.u > flat ? 1 : 0.62; // a la punta enganxada al vidre es veuen de cara
      g += `<g transform="translate(${f(c[0])} ${f(c[1])}) rotate(${f(ang)})">`
        + `<ellipse rx="${f(r)}" ry="${f(r * sq)}" fill="url(#sucker)" stroke="${pal.sucker}" stroke-width="${f(Math.max(0.5, r * 0.18))}"/>`
        + `<ellipse rx="${f(r * 0.42)}" ry="${f(r * 0.42 * sq)}" cy="${f(r * 0.06)}" fill="${pal.cup}" opacity=".8"/>`
        + `<ellipse rx="${f(r * 0.5)}" ry="${f(r * 0.18 * sq)}" cy="${f(-r * 0.45 * sq)}" fill="#fff" opacity=".45"/></g>`;
      next = q.s + r * 2.35;
    }
  }
  // Taquetes de pell.
  for (const q of fr) {
    if (rand() > 0.16 || q.u > 0.8) continue;
    const w = width(q.u);
    const c = add(q.p, mul(q.n, -w * (0.05 + rand() * 0.3) * side));
    g += `<ellipse cx="${f(c[0])}" cy="${f(c[1])}" rx="${f(w * 0.07 + 0.4)}" ry="${f(w * 0.045 + 0.3)}" fill="${pal.spot}" opacity=".5"/>`;
  }
  return g + `</g>`;
}

// Bombolla de sabó realista.
function bubble(x, y, r) {
  return `<g opacity=".9"><circle cx="${f(x)}" cy="${f(y)}" r="${f(r)}" fill="url(#bubble)" stroke="#fff" stroke-opacity=".75" stroke-width="${f(Math.max(0.6, r * 0.09))}"/>`
    + `<ellipse cx="${f(x - r * 0.35)}" cy="${f(y - r * 0.38)}" rx="${f(r * 0.28)}" ry="${f(r * 0.17)}" transform="rotate(-35 ${f(x - r * 0.35)} ${f(y - r * 0.38)})" fill="#fff" opacity=".9"/>`
    + `<circle cx="${f(x + r * 0.42)}" cy="${f(y + r * 0.4)}" r="${f(r * 0.1)}" fill="#fff" opacity=".6"/></g>`;
}

// Taques i papil·les dins d'una el·lipse (mantell).
function speckles(cx, cy, rx, ry, n, pal) {
  let g = "";
  for (let i = 0; i < n; i++) {
    const a = rand() * Math.PI * 2, d = Math.sqrt(rand()) * 0.92;
    const x = cx + Math.cos(a) * rx * d, y = cy + Math.sin(a) * ry * d;
    const r = 0.8 + rand() * 2.6;
    const lightSide = x < cx && y < cy;
    g += `<ellipse cx="${f(x)}" cy="${f(y)}" rx="${f(r)}" ry="${f(r * (0.6 + rand() * 0.3))}" transform="rotate(${f(rand() * 180)} ${f(x)} ${f(y)})" fill="${lightSide && rand() > 0.4 ? pal.light : pal.spot}" opacity="${f(0.25 + rand() * 0.35)}"/>`;
  }
  return g;
}

function defs(pal, bodyCenter, bodyRadius) {
  return `<defs>
  <clipPath id="frame"><rect width="${W}" height="${H}" rx="${R}"/></clipPath>
  <linearGradient id="sea" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#d9f0fb"/><stop offset=".45" stop-color="#a9dbf2"/><stop offset="1" stop-color="#6fb7df"/>
  </linearGradient>
  <radialGradient id="glow" cx=".5" cy="0" r=".8"><stop offset="0" stop-color="#fff" stop-opacity=".7"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
  <radialGradient id="body" gradientUnits="userSpaceOnUse" cx="${bodyCenter[0]}" cy="${bodyCenter[1]}" r="${bodyRadius}">
    <stop offset="0" stop-color="${pal.light}"/><stop offset=".38" stop-color="${pal.mid}"/><stop offset=".8" stop-color="${pal.dark}"/><stop offset="1" stop-color="${pal.deep}"/>
  </radialGradient>
  <radialGradient id="sucker" cx=".45" cy=".35" r=".7"><stop offset="0" stop-color="#fff4f2"/><stop offset=".6" stop-color="${pal.suckerFill}"/><stop offset="1" stop-color="${pal.sucker}"/></radialGradient>
  <radialGradient id="bubble" cx=".4" cy=".35" r=".65"><stop offset="0" stop-color="#fff" stop-opacity=".05"/><stop offset=".75" stop-color="#fff" stop-opacity=".12"/><stop offset="1" stop-color="#e8f7ff" stop-opacity=".55"/></radialGradient>
  <radialGradient id="iris" cx=".45" cy=".4" r=".6"><stop offset="0" stop-color="${pal.iris1}"/><stop offset=".7" stop-color="${pal.iris2}"/><stop offset="1" stop-color="#1a0d08"/></radialGradient>
  <radialGradient id="socket" cx=".5" cy=".4" r=".6"><stop offset="0" stop-color="${pal.light}" stop-opacity=".55"/><stop offset="1" stop-color="${pal.mid}" stop-opacity="0"/></radialGradient>
  <filter id="soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="2.2"/></filter>
  <filter id="blur6" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="6"/></filter>
  <filter id="skin" x="0" y="0" width="100%" height="100%">
    <feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" seed="4" result="n"/>
    <feColorMatrix in="n" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -1.4 1.05" result="a"/>
    <feComposite in="a" in2="SourceGraphic" operator="in"/>
  </filter>
</defs>`;
}

// Fons: mar clar, raigs de llum, càustiques i bombolles.
function sea(bubbles) {
  let g = `<rect width="${W}" height="${H}" fill="url(#sea)"/><rect width="${W}" height="${H * 0.6}" fill="url(#glow)"/>`;
  g += `<g fill="#fff" opacity=".16" filter="url(#blur6)">`
    + `<path d="M60 -10 L95 -10 L150 230 L105 230Z"/><path d="M180 -10 L200 -10 L235 230 L205 230Z"/><path d="M290 -10 L330 -10 L370 230 L320 230Z"/></g>`;
  g += `<g fill="none" stroke="#fff" stroke-width="1.4" stroke-linecap="round" opacity=".35">`;
  for (let i = 0; i < 9; i++) {
    const x = 10 + i * 45 + rand() * 12, y = 10 + rand() * 14;
    g += `<path d="M${f(x)} ${f(y)} q8 -5 16 0 t16 0"/>`;
  }
  g += `</g>`;
  return g + bubbles.map(([x, y, r]) => bubble(x, y, r)).join("");
}

// Ull "realista però expressiu".
function eye(x, y, s, { look = [1, 0], lid = 0.35, sad = false, outer = 0, pal }) {
  const ix = x + look[0] * s * 0.28, iy = y + look[1] * s * 0.22;
  let g = `<ellipse cx="${x}" cy="${y + s * 0.05}" rx="${f(s * 1.55)}" ry="${f(s * 1.35)}" fill="url(#socket)"/>`;
  g += `<ellipse cx="${x}" cy="${y}" rx="${f(s)}" ry="${f(s * 0.88)}" fill="#fbf6f0"/>`;
  g += `<clipPath id="eye${x}"><ellipse cx="${x}" cy="${y}" rx="${f(s)}" ry="${f(s * 0.88)}"/></clipPath>`;
  g += `<g clip-path="url(#eye${x})">`;
  g += `<circle cx="${f(ix)}" cy="${f(iy)}" r="${f(s * 0.62)}" fill="url(#iris)"/>`;
  g += `<ellipse cx="${f(ix)}" cy="${f(iy)}" rx="${f(s * 0.34)}" ry="${f(s * 0.3)}" fill="#0f0806"/>`;
  g += `<circle cx="${f(ix - s * 0.2)}" cy="${f(iy - s * 0.24)}" r="${f(s * 0.17)}" fill="#fff"/>`;
  g += `<circle cx="${f(ix + s * 0.2)}" cy="${f(iy + s * 0.18)}" r="${f(s * 0.08)}" fill="#fff" opacity=".85"/>`;
  if (sad) g += `<ellipse cx="${x}" cy="${f(y + s * 0.62)}" rx="${f(s * 0.8)}" ry="${f(s * 0.16)}" fill="#fff" opacity=".55"/>`;
  // Parpella superior (ombra interna + pell).
  const top = y - s * 0.88, cut = top + s * 1.76 * lid;
  // En la cara trista la parpella cau pel costat de fora.
  const d = s * 0.4 * (outer ? 1 : 0);
  const yl = outer < 0 ? cut + d : cut - d * 0.6, yr = outer > 0 ? cut + d : cut - d * 0.6;
  g += `<path d="M${f(x - s * 1.2)} ${f(top - 4)} L${f(x + s * 1.2)} ${f(top - 4)} L${f(x + s * 1.2)} ${f(yr)} Q${x} ${f(cut + s * 0.18)} ${f(x - s * 1.2)} ${f(yl)} Z" fill="url(#body)"/>`;
  g += `<path d="M${f(x - s * 1.2)} ${f(yl)} Q${x} ${f(cut + s * 0.18)} ${f(x + s * 1.2)} ${f(yr)}" stroke="${pal.deep}" stroke-width="${f(s * 0.16)}" fill="none" opacity=".7"/>`;
  g += `</g>`;
  g += `<ellipse cx="${x}" cy="${y}" rx="${f(s)}" ry="${f(s * 0.88)}" fill="none" stroke="${pal.deep}" stroke-width="${f(s * 0.12)}" opacity=".55"/>`;
  return g;
}

function svg(pal, center, radius, bubbles, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W * 2}" height="${H * 2}">
${defs(pal, center, radius)}
<g clip-path="url(#frame)">
${sea(bubbles)}
${body}
</g>
</svg>
`;
}

const GRANATE = {
  light: "#d0596b", mid: "#9e2f43", dark: "#7a1f31", deep: "#4f1020", shade: "#3f0a17",
  spot: "#6e1a2b", belly: "#e7a4ab", sucker: "#c98f95", suckerFill: "#f1cfcf", cup: "#b4707a",
  iris1: "#b0723e", iris2: "#5c2f14",
};
const BLAVOS = {
  light: "#6d86c2", mid: "#3d5590", dark: "#2b3f73", deep: "#18254a", shade: "#101a38",
  spot: "#24366a", belly: "#b6a7cf", sucker: "#9d8db8", suckerFill: "#ddd3ec", cup: "#7e6c9c",
  iris1: "#4e6a9e", iris2: "#1f2f55",
};

// Silueta única del cos (mantell + cap + faldilla), amb textura retallada a dins.
function bodyShape(id, outline, pal, { cx, cy, rx, ry, n = 80, shine }) {
  const d = smoothPath(outline, true);
  let g = `<clipPath id="${id}"><path d="${d}"/></clipPath>`;
  g += `<path d="${d}" fill="url(#body)"/>`;
  g += `<g clip-path="url(#${id})">`;
  g += `<g opacity=".9">${speckles(cx, cy, rx, ry, n, pal)}</g>`;
  g += `<path d="${d}" fill="${pal.deep}" filter="url(#skin)" opacity=".22"/>`;
  // Vora fosca interior per donar volum.
  g += `<path d="${d}" fill="none" stroke="${pal.shade}" stroke-width="14" opacity=".35" filter="url(#blur6)"/>`;
  if (shine) g += `<ellipse cx="${shine[0]}" cy="${shine[1]}" rx="${shine[2]}" ry="${shine[3]}" transform="rotate(${shine[4]} ${shine[0]} ${shine[1]})" fill="#fff" opacity=".22" filter="url(#blur6)"/>`;
  return g + `</g>`;
}

// ---------- 1. Normal: pop a l'esquerra, mira la ratxa a la dreta ----------
function normal() {
  seed = 11;
  const p = GRANATE;
  let b = "";
  b += tentacle([[110, 190], [160, 215], [230, 222], [300, 240]], { w0: 38, w1: 8, side: -1, pal: p, light: 0.6 });
  // Tentacle que s'estira cap a la ratxa.
  b += tentacle([[130, 165], [190, 160], [255, 150], [316, 146], [350, 132], [358, 112], [344, 104], [336, 112]], { w0: 38, w1: 5, side: 1, pal: p });
  // Tentacle inferior que surt cap a la dreta.
  b += tentacle([[130, 190], [205, 196], [280, 184], [345, 194], [410, 208]], { w0: 40, w1: 10, side: 1, pal: p });
  b += bodyShape("bn", [[-40, 40], [-14, -24], [56, -38], [118, -16], [150, 28], [158, 66], [178, 92], [190, 114], [192, 142], [178, 166], [156, 186], [132, 206], [112, 232], [-30, 232]], p,
    { cx: 70, cy: 90, rx: 120, ry: 120, n: 110, shine: [52, 34, 46, 20, -30] });
  // Vora retroil·luminada del mantell.
  b += `<path d="M118 -4 Q154 28 154 62" stroke="#ffd9de" stroke-width="3" fill="none" opacity=".35" filter="url(#soft)"/>`;
  // Ull que mira cap a la dreta (cap a la xifra), amb cella-arruga.
  b += eye(154, 118, 17, { look: [1, -0.1], lid: 0.22, pal: p });
  b += `<path d="M132 92 Q154 80 176 92" stroke="${p.deep}" stroke-width="3.2" fill="none" stroke-linecap="round" opacity=".75"/>`;
  b += `<path d="M166 146 Q176 150 184 146" stroke="${p.deep}" stroke-width="2.4" fill="none" stroke-linecap="round" opacity=".55"/>`;
  return svg(p, [60, 40], 230, [[220, 40, 9], [205, 70, 4], [372, 70, 6], [362, 172, 8], [384, 150, 3.5], [196, 108, 3], [252, 30, 5], [20, 200, 5]], b);
}

// ---------- 2. Feliç: pop al mig amb els braços arquejats amunt ----------
function happy() {
  seed = 23;
  const p = GRANATE;
  let b = "";
  const arms = [
    [[190, 150], [130, 150], [86, 124], [68, 84], [74, 52], [92, 44], [100, 54]],
    [[190, 170], [124, 184], [66, 174], [34, 142], [26, 106], [38, 90], [48, 96]],
    [[190, 190], [130, 214], [70, 222], [14, 206]],
  ];
  const mirror = (pts) => pts.map(([x, y]) => [400 - x, y]);
  for (const a of arms.slice().reverse()) {
    b += tentacle(a, { w0: 36, w1: 6, side: -1, pal: p });
    b += tentacle(mirror(a), { w0: 36, w1: 6, side: 1, pal: p });
  }
  b += bodyShape("bh", [[200, -6], [256, 8], [280, 56], [270, 100], [250, 128], [246, 160], [262, 196], [250, 232], [150, 232], [138, 196], [154, 160], [150, 128], [130, 100], [120, 56], [144, 8]], p,
    { cx: 200, cy: 100, rx: 80, ry: 120, n: 90, shine: [172, 28, 36, 16, -20] });
  for (const x of [170, 230]) {
    b += `<ellipse cx="${x}" cy="102" rx="20" ry="15" fill="url(#socket)"/>`;
    b += `<path d="M${x - 13} 106 Q${x} 90 ${x + 13} 106" stroke="#2a0710" stroke-width="4.4" fill="none" stroke-linecap="round"/>`;
    b += `<path d="M${x - 10} 88 Q${x} 82 ${x + 10} 87" stroke="${p.deep}" stroke-width="2.2" fill="none" stroke-linecap="round" opacity=".55"/>`;
  }
  b += `<ellipse cx="152" cy="120" rx="11" ry="6" fill="#ff8c9b" opacity=".6" filter="url(#soft)"/>`;
  b += `<ellipse cx="248" cy="120" rx="11" ry="6" fill="#ff8c9b" opacity=".6" filter="url(#soft)"/>`;
  b += `<path d="M186 113 Q200 134 214 113 Q200 118 186 113Z" fill="#3a0812"/><path d="M192 121 Q200 130 208 121 Q200 124 192 121Z" fill="#e0707e"/>`;
  b += `<g stroke="#ffd36e" stroke-width="3.4" stroke-linecap="round"><path d="M126 130 l-8 -7"/><path d="M122 146 l-11 0"/><path d="M274 130 l8 -7"/><path d="M278 146 l11 0"/></g>`;
  return svg(p, [180, 30], 230, [[112, 22, 8], [130, 50, 3.5], [292, 22, 7], [300, 50, 3.5], [358, 30, 5], [40, 30, 4], [372, 190, 6], [26, 190, 5]], b);
}

// ---------- 3. Trist: ratxa 0, pop blavós a la dreta amb un braç al vidre ----------
function sad() {
  seed = 37;
  const p = BLAVOS;
  let b = "";
  b += tentacle([[300, 190], [250, 204], [190, 210], [140, 230]], { w0: 38, w1: 12, side: 1, pal: p, light: 0.7 });
  b += bodyShape("bs", [[330, -12], [396, 8], [424, 80], [414, 150], [410, 232], [236, 232], [228, 200], [222, 164], [230, 124], [242, 82], [268, 26]], p,
    { cx: 330, cy: 110, rx: 100, ry: 120, n: 90, shine: [310, 26, 40, 16, 10] });
  // Ulls grossos i humits mirant cap al 0, amb la parpella caiguda per fora.
  b += eye(262, 114, 17, { look: [-1, -0.1], lid: 0.16, sad: true, outer: -1, pal: p });
  b += eye(314, 120, 16, { look: [-1, -0.1], lid: 0.16, sad: true, outer: 1, pal: p });
  b += `<path d="M244 98 Q260 94 274 84" stroke="${p.deep}" stroke-width="3.4" fill="none" stroke-linecap="round"/>`;
  b += `<path d="M300 90 Q316 94 330 104" stroke="${p.deep}" stroke-width="3.4" fill="none" stroke-linecap="round"/>`;
  // Llàgrima a punt de caure.
  b += `<path d="M250 136 q-4 8 0 11 q4 -3 0 -11Z" fill="#dff3ff" opacity=".9"/>`;
  // Braç que puja i es recolza al vidre de la pantalla.
  b += tentacle([[300, 200], [252, 188], [214, 160], [194, 122], [188, 96]], { w0: 40, w1: 30, side: -1, pal: p, suckers: true });
  // Punta aplanada contra el vidre: ventoses vistes de cara i marca d'humitat.
  b += `<ellipse cx="186" cy="80" rx="30" ry="34" fill="#fff" opacity=".18" filter="url(#soft)"/>`;
  b += `<ellipse cx="187" cy="80" rx="23" ry="27" fill="url(#body)"/>`;
  b += `<ellipse cx="187" cy="80" rx="23" ry="27" fill="${p.belly}" opacity=".35"/>`;
  for (const [x, y, r] of [[180, 64, 3.6], [192, 66, 3.6], [178, 76, 4.2], [192, 78, 4.2], [180, 89, 4.6], [193, 91, 4.4], [186, 101, 4.6]]) {
    b += `<circle cx="${x}" cy="${y}" r="${r}" fill="url(#sucker)" stroke="${p.sucker}" stroke-width=".9"/><circle cx="${x}" cy="${y}" r="${f(r * 0.4)}" fill="${p.cup}"/>`;
  }
  b += `<path d="M168 62 Q172 54 180 52" stroke="#fff" stroke-width="2" fill="none" stroke-linecap="round" opacity=".8"/>`;
  b += `<path d="M268 150 Q278 143 290 150" stroke="${p.deep}" stroke-width="2.6" fill="none" stroke-linecap="round" opacity=".8"/>`;
  // Reflex del vidre en diagonal.
  b += `<path d="M0 0 L110 0 L30 220 L0 220Z" fill="#fff" opacity=".07"/>`;
  return svg(p, [300, 30], 230, [[40, 40, 7], [64, 22, 3.5], [150, 40, 8], [140, 150, 3.5], [30, 170, 8], [56, 194, 4], [120, 190, 5], [372, 14, 4]], b);
}

mkdirSync(OUT, { recursive: true });
writeFileSync(OUT + "normal.svg", normal());
writeFileSync(OUT + "happy.svg", happy());
writeFileSync(OUT + "sad.svg", sad());
console.log("OK", OUT);

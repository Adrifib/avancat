type Pen = CanvasRenderingContext2D;

function box(ctx: Pen, x: number, y: number, w: number, h: number, r: number, fill: string | CanvasGradient) {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function velvet(ctx: Pen, width: number, height: number) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, height);
  ctx.clip();
  const folds = ctx.createLinearGradient(0, 0, 35, 0);
  for (const [stop, hue] of [[0,"#430f31"], [.2,"#8d1946"], [.44,"#c93656"],
    [.62,"#a42048"], [.92,"#510d2a"], [1,"#430f31"]] as const) folds.addColorStop(stop, hue);
  for (let x = 0; x < width; x += 35) {
    ctx.save();
    ctx.translate(x, 0);
    ctx.fillStyle = folds;
    ctx.fillRect(0, 0, 36, height);
    ctx.restore();
  }
  const shade = ctx.createLinearGradient(0, 0, 0, height);
  shade.addColorStop(0, "#260a22a6");
  shade.addColorStop(.4, "#34081e00");
  shade.addColorStop(1, "#230c27a6");
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, width, height);
  for (const inset of [3, 8]) {
    ctx.fillStyle = "#edb857";
    ctx.fillRect(width - inset, 0, inset === 3 ? 2 : 1, height);
    ctx.fillRect(0, height - 12 - inset, width, 1.5);
  }
  ctx.restore();
}

function rope(ctx: Pen, progress: number, t: number) {
  const x = 20 + progress * 320;
  const sag = (at: number) => 16 * Math.sin((at - 20) / 320 * Math.PI);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, -25, 360 - x, 60);
  ctx.clip();
  for (let i = 12; i <= 350; i += 8) {
    ctx.save();
    ctx.translate(i, sag(i));
    ctx.rotate(-.53 + .15 * Math.cos(i * Math.PI / 320));
    box(ctx, -6, -8, 12, 16, 5, "#643322");
    box(ctx, -5, -8, 10, 13, 5, "#ca7840");
    box(ctx, -4, -7, 8, 8, 4, "#ffcb79");
    box(ctx, -2, -6, 5, 3, 1, "#ffe8a7");
    ctx.restore();
  }
  ctx.restore();
  ctx.translate(x, sag(x));
  const glow = ctx.createRadialGradient(0, -6, 0, 0, -6, 53);
  glow.addColorStop(0, "#fff699");
  glow.addColorStop(.32, "#ff7015a6");
  glow.addColorStop(1, "#ff491000");
  ctx.fillStyle = glow;
  ctx.fillRect(-54, -60, 108, 108);
  for (let i = 0; i < 16; i++) {
    const age = (t / 600 + i * .173) % 1;
    ctx.fillStyle = i % 2 ? "#ffd965" : "#ff872b";
    ctx.fillRect(age * (Math.sin(i * 42) * 32 - 10), -age * 48, 2, 3);
  }
  for (const [scale, hue] of [[1,"#ff4a18"], [.76,"#ffb314"], [.48,"#ffffc8"]] as const) {
    ctx.save();
    ctx.translate(0, 7);
    ctx.scale(scale, scale);
    ctx.fillStyle = hue;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(-18, -3, -15, -20, -8, -27);
    ctx.quadraticCurveTo(-9, -17, -4, -19);
    ctx.quadraticCurveTo(3, -28, -2 + Math.sin(t / 100) * 6, -46 + Math.cos(t / 87) * 4);
    ctx.bezierCurveTo(14, -32, 4, -19, 13, -24);
    ctx.quadraticCurveTo(20, -6, 0, 0);
    ctx.fill();
    ctx.restore();
  }
}

export function paintStage(ctx: Pen, ms: number, height: number, closed = 0, result = false) {
  ctx.setTransform(2, 0, 0, 2, 0, 0);
  const mid = height * .44;
  const sky = ctx.createRadialGradient(180, mid, 5, 180, mid, 205);
  sky.addColorStop(0, "#703757");
  sky.addColorStop(.7, "#311c43");
  sky.addColorStop(1, "#160e2b");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 360, height);
  ctx.textAlign = "center";
  if (closed < 1) {
    for (let i = 0; i < 80; i++) {
      const x = (137 * i) % 360;
      const y = (73 * i) % height;
      ctx.fillStyle = i % 3 ? "#ffce803b" : "#ffdfa7aa";
      ctx.fillRect(x, y, 2, 2);
    }
    ctx.fillStyle = "#ffda8b";
    ctx.font = "bold 12px system-ui";
    ctx.fillText("✦   S E G O N S   ✦", 180, mid - 61);
    const digits = (ms / 1000).toFixed(result ? 3 : 2).replace(".", "").padStart(result ? 5 : 4, "0");
    const width = Math.min(60, 244 / digits.length);
    for (let i = 0; i < digits.length; i++) {
      const decimal = digits.length - (result ? 3 : 2);
      const x = 180 + (i - (digits.length - 1) / 2) * width + (i < decimal ? -7 : 7);
      box(ctx, x - width / 2 + 2, mid - 43, width - 4, 88, 9, "#120c25");
      box(ctx, x - width / 2 + 3, mid - 42, width - 6, 82, 8, "#ffda9d");
      box(ctx, x - width / 2 + 3, mid - 42, width - 6, 42, 8, "#fff1cd");
      ctx.fillStyle = "#35182c";
      ctx.font = "bold 58px monospace";
      ctx.fillText(digits[i], x, mid + 19, width - 9);
      ctx.fillStyle = "#36122c47";
      ctx.fillRect(x - width / 2 + 2, mid - 2, width - 4, 2);
      if (i === decimal) box(ctx, x - width / 2 - 11, mid + 29, 8, 10, 4, "#ffeaaa");
    }
    ctx.save();
    ctx.translate(0, mid + 81);
    rope(ctx, Math.min(1, ms / 10000), ms);
    ctx.restore();
  }
  const opening = 14 + closed * 167;
  velvet(ctx, opening, height);
  ctx.save();
  ctx.translate(360, 0);
  ctx.scale(-1, 1);
  velvet(ctx, opening, height);
  ctx.restore();
  if (closed === 1) {
    ctx.save();
    ctx.translate(180, height / 2);
    ctx.rotate(Math.PI / 4);
    box(ctx, -43, -43, 86, 86, 16, "#ffce7a");
    box(ctx, -40, -40, 80, 80, 14, "#471331");
    ctx.rotate(-Math.PI / 4);
    ctx.fillStyle = "#ffe1a3";
    ctx.font = "bold 35px Georgia";
    ctx.fillText("✦", 0, 12);
    ctx.restore();
  }
}

import { hitBeat, sideAt, type Match, type Side } from "./pong";

const colors = { left: "#4df4ee", right: "#ff83b9" };
const targetX = (side: Side) => side === "left" ? 91 : 269;
const netY = 139;

// Draw the skyline and table once. The moving ball and rackets are a separate layer.
export function makeCourt() {
  const image = document.createElement("canvas");
  image.width = 720;
  image.height = 472;
  const ctx = image.getContext("2d")!;
  ctx.scale(2, 2);
  const sky = ctx.createLinearGradient(0, 0, 0, 113);
  sky.addColorStop(0, "#22184a");
  sky.addColorStop(.4, "#713887");
  sky.addColorStop(.75, "#f77589");
  sky.addColorStop(1, "#ffb568");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 360, 236);
  for (let i = 0; i < 50; i++) {
    ctx.fillStyle = i % 3 ? "#ebceff88" : "#fffbde";
    ctx.fillRect(i * 83 % 360, i * 19 % 51, 1.3, 1.3);
  }
  ctx.save();
  ctx.beginPath();
  ctx.arc(180, 59, 39, 0, Math.PI * 2);
  ctx.clip();
  const sunset = ctx.createLinearGradient(0, 19, 0, 96);
  sunset.addColorStop(0, "#fff5ab");
  sunset.addColorStop(1, "#ff6d82");
  ctx.fillStyle = sunset;
  ctx.fillRect(140, 19, 80, 31);
  for (let i = 0; i < 7; i++) ctx.fillRect(140, 51 + i * 7, 80, 6 - i * .65);
  ctx.restore();

  for (let layer = 0; layer < 2; layer++) {
    for (let i = 0; i < 35; i++) {
      const x = i * 11 - layer * 6;
      const height = 13 + (i * 43 % 37 + 16 * (1 - layer)) * Math.abs(x - 180) / 160;
      ctx.fillStyle = layer ? "#241848" : "#643575";
      ctx.fillRect(x, 101 - height, 12, height);
      if (i % 4 === 1) ctx.fillRect(x + 5, 90 - height, 1, 13);
      for (let j = 0; j < height - 8; j += 5) {
        ctx.fillStyle = (i + j) % 2 ? "#fd86ba88" : "#8ab4ff99";
        if ((i + j) % 3) ctx.fillRect(x + 3, 105 - height + j, 4, 1.5);
      }
    }
  }
  ctx.fillStyle = "#171334";
  ctx.fillRect(0, 100, 360, 140);
  ctx.strokeStyle = "#572e73";
  ctx.lineWidth = .7;
  ctx.beginPath();
  for (let i = -10; i <= 10; i++) {
    ctx.moveTo(180 + i * 17, 100);
    ctx.lineTo(180 + i * 78, 236);
  }
  for (let i = 0; i <= 10; i++) {
    ctx.moveTo(0, 100 + i * i * 1.3);
    ctx.lineTo(360, 100 + i * i * 1.3);
  }
  ctx.stroke();
  for (const side of ["left", "right"] as const) {
    const sign = side === "left" ? -1 : 1;
    const fill = ctx.createLinearGradient(0, 92, 0, 210);
    fill.addColorStop(0, "#302a77");
    fill.addColorStop(1, side === "left" ? "#146584" : "#8b336d");
    ctx.beginPath();
    ctx.moveTo(180, 92);
    ctx.lineTo(180 + sign * 88, 92);
    ctx.lineTo(180 + sign * 166, 209);
    ctx.lineTo(180, 209);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = colors[side];
    ctx.lineWidth = 2;
    ctx.shadowColor = colors[side];
    ctx.shadowBlur = 10;
    ctx.stroke();
    ctx.shadowBlur = 0;
  }
  ctx.fillStyle = "#dfdfff";
  ctx.fillRect(179, 92, 2, 117);
  ctx.fillStyle = "#1c1638bb";
  ctx.fillRect(57, netY - 16, 246, 16);
  ctx.fillStyle = "#c8bfff6b";
  for (let i = 58; i < 303; i += 5) ctx.fillRect(i, netY - 16, .6, 16);
  for (let i = 0; i < 4; i++) ctx.fillRect(57, netY - 4 * i, 246, .6);
  ctx.fillStyle = "#f6e1ff";
  ctx.fillRect(56, netY - 17, 248, 2);
  for (const x of [54, 302]) ctx.fillRect(x, netY - 19, 4, 23);
  return image;
}

function racket(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, color: string) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.fillStyle = "#ffcc93";
  ctx.fillRect(-4, 10, 8, 21);
  ctx.fillStyle = "#8a4563";
  ctx.fillRect(-4, 22, 8, 3);
  ctx.beginPath();
  ctx.ellipse(0, 0, 15, 17, 0, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = "#fff2cc";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}

export function paintPong(ctx: CanvasRenderingContext2D, court: HTMLCanvasElement,
                          beat: number, match: Match, reduced: boolean) {
  ctx.setTransform(2, 0, 0, 2, 0, 0);
  ctx.drawImage(court, 0, 0, 360, 236);
  const target = hitBeat(match.played);
  const side = sideAt(match.played);
  const previous = match.played ? sideAt(match.played - 1) : undefined;
  const sinceTouch = beat - match.feedbackBeat;
  const progress = Math.max(0, Math.min(1, beat - target + 1));
  const outgoing = previous && match.returned && beat < target - 1;
  const outgoingProgress = Math.min(1, Math.max(0,
    sinceTouch / Math.max(.1, target - 1 - match.feedbackBeat)));
  const opponentX = 180 + 37 * Math.sin(match.played * 2.4);
  const lastX = 180 + 37 * Math.sin((match.played - 1) * 2.4);
  const slide = reduced || !previous || beat >= target - 1 ? 1 : outgoingProgress;
  const paddleX = lastX + (opponentX - lastX) * slide;
  const rallyX = outgoing
    ? targetX(previous) + (opponentX - targetX(previous)) * outgoingProgress
    : opponentX + (targetX(side) - opponentX) * progress;

  racket(ctx, paddleX, 78, 2.5, "#ef507b");
  for (const lane of ["left", "right"] as const) {
    const x = targetX(lane);
    const active = lane === side && beat >= target - 1.35;
    const contact = previous === lane && match.returned && sinceTouch < .45;
    ctx.strokeStyle = active || contact ? "#ffffff" : colors[lane];
    ctx.lineWidth = active ? 3 : 1.5;
    ctx.fillStyle = active ? colors[lane] + "66" : "#15193777";
    ctx.beginPath();
    ctx.ellipse(x, 183, 25, 12, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    if (active || contact) {
      const extra = contact ? 40 * sinceTouch : reduced ? 4 : (1 - progress) * 28;
      ctx.strokeStyle = colors[lane];
      ctx.beginPath();
      ctx.ellipse(x, 183, 25 + extra, 12 + extra * .58, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    const sign = lane === "left" ? -1 : 1;
    const swing = contact && !reduced ? 1 - sinceTouch / .45 : 0;
    racket(ctx, x + sign * (22 - swing * 20), 200 - swing * 24, -sign * .85, colors[lane]);
  }
  if (!outgoing && (!side || (previous && beat < target - 1))) return;
  const t = outgoing ? 1 - outgoingProgress : progress;
  const ground = 92 + t * 91;
  const arc = Math.abs(Math.sin(t * Math.PI * 1.55)) * (1 - t);
  const y = ground - (1 - t) * 19 - arc * 48;
  ctx.fillStyle = "#0a102c80";
  ctx.beginPath();
  ctx.ellipse(rallyX, ground + 4, 5 + t * 5, 3, 0, 0, 2 * Math.PI);
  ctx.fill();
  ctx.shadowColor = "#ffe16a";
  ctx.shadowBlur = 16;
  ctx.fillStyle = "#ffe054";
  ctx.beginPath();
  ctx.arc(rallyX, y, 5 + t * 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = "#fffce3";
  ctx.lineWidth = 1.8;
  ctx.stroke();
}

import type { Trail } from "./trail";

const floor = 181;
const fur: Record<string, string> = {
  x: "#432740", o: "#ef6326", a: "#ffa137", w: "#fff2cc", r: "#c62949", b: "#132e45",
};
const fox = [
  "...........x....x...",
  "...........xo..ox...",
  "...........xaooax...",
  "..........xaaaaaox..",
  "..........xaaaaxax..",
  "..........xowaawwwbb",
  ".........rrrowwwwx..",
  "......rrr.xrrrxx....",
  ".....xoooaooowx.....",
  "....xooaaaaoowx.....",
  "....xoooowwwwx......",
  ".....xxxxxxxx.......",
];

function drawFox(ctx: CanvasRenderingContext2D, trail: Trail) {
  const running = trail.distance > 0 && !trail.altitude;
  const stride = Math.sin(trail.distance / 6);
  ctx.save();
  ctx.translate(42, floor - 33 - Math.round(trail.altitude) - (running ? Math.round(Math.abs(stride) * 2) : 0));
  const tail = Math.round(stride * 2);
  ctx.fillStyle = fur.x;
  ctx.fillRect(-6, 11 + tail, 9, 8);
  ctx.fillRect(-2, 15 + tail, 14, 7);
  ctx.fillStyle = fur.o;
  ctx.fillRect(-2, 15 + tail, 13, 5);
  ctx.fillStyle = fur.w;
  ctx.fillRect(-6, 11 + tail, 6, 6);
  ctx.fillStyle = fur.x;
  for (const [x, direction] of [[10,-1], [16,1], [21,-1], [27,1]]) {
    const offset = trail.altitude ? direction * 2 : Math.round(direction * stride * 1.5);
    const lift = running ? Math.round(Math.max(0, direction * Math.cos(trail.distance / 6)) * 3) : 0;
    ctx.fillStyle = direction === 1 ? "#ae492c" : fur.o;
    ctx.fillRect(x, 21, 3, 5);
    ctx.fillRect(x + offset, 25, 3, 6 - lift);
    ctx.fillStyle = fur.x;
    ctx.fillRect(x + offset, 30 - lift, 4, 3);
  }
  fox.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const color = fur[row[x]];
      if (color) {
        ctx.fillStyle = color;
        ctx.fillRect(x * 2, y * 2, 2, 2);
      }
    }
  });
  ctx.restore();
}

export function paintTrail(ctx: CanvasRenderingContext2D, trail: Trail, reduced: boolean) {
  const distance = trail.distance;
  const drift = reduced ? 0 : distance;
  function rect(color: string, x: number, y: number, w: number, h: number) {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), w, h);
  }
  function shape(color: string, ...points: number[]) {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
    ctx.closePath();
    ctx.fill();
  }
  function line(color: string, x: number, y: number, width: number) {
    rect(color, x, y, width, 2);
  }
  function pine(x: number, y: number, height: number, color: string) {
    rect(color, x - 1, y - height / 2, 3, height / 2);
    for (let i = 0; i < 3; i++) {
      const top = y - height + i * height * .21;
      const base = top + height * .47;
      const span = height * (.13 + i * .04);
      shape(color, x, top, x + span, base, x - span, base);
    }
  }

  const sky = ctx.createLinearGradient(0, 0, 0, 138);
  sky.addColorStop(0, "#7886cf");
  sky.addColorStop(.42, "#f5a1a1");
  sky.addColorStop(.86, "#ffda99");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 360, 140);
  for (const [radius, color] of [[37, "#ffe9a533"], [29, "#fff5b34d"], [22, "#fff5bf"]] as const) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(242, 68, radius, 0, 2 * Math.PI);
    ctx.fill();
  }
  for (let i = 0; i < 5; i++) {
    const x = ((i * 109 + 500 - drift * .03 % 470) % 470) - 70;
    const y = 16 + (i * 17) % 55;
    rect("#ffe2ce88", x, y, 56, 3);
    rect("#ffe2ce88", x + 17, y - 3, 26, 3);
    line("#ffe2ce88", x + 42, y + 6, 30);
  }
  for (let i = 0; i < 3; i++) {
    const x = 157 + i * 12;
    const y = 37 - i * 4 + (i === 2 ? 8 : 0);
    shape("#654870", x - 5, y, x, y + 2, x + 5, y - 1, x, y + 4);
  }
  for (let x = -120 - drift * .065 % 360; x < 360; x += 360) {
    shape("#ab7c9e", x, 139, x + 96, 71, x + 141, 91, x + 221, 44, x + 332, 119, x + 398, 85, x + 480, 139);
    shape("#806198", x + 221, 44, x + 332, 119, x + 230, 102, x + 244, 86);
    shape("#ffe1cd", x + 168, 75, x + 221, 44, x + 260, 70, x + 228, 59, x + 215, 72, x + 216, 60);
  }
  for (let x = -drift * .12 % 180; x < 540; x += 180) {
    shape("#625885", x - 90, 133, x, 91, x + 49, 112, x + 104, 100, x + 180, 133);
    for (let i = 0; i < 18; i++) pine(x + i * 10, 134, 11 + i * 13 % 22, "#475378");
  }
  rect("#81babe", 0, 133, 360, 44);
  for (let i = 0; i < 35; i++) {
    line("#abd8ca", (i * 79 + 400 - drift * .18 % 400) % 400 - 30, 134 + i * 7 % 33, 5 + i % 23);
  }
  for (let i = 0; i < 8; i++) line("#ffdf9c", 206 + i * 13 % 29, 134 + i * 4, 46 - i * 3);
  for (let x = -drift * .36 % 320; x < 440; x += 320) {
    for (const [dx, height] of [[-50, 42], [-31, 75], [0, 94], [25, 61], [49, 37], [150, 25]]) {
      pine(x + dx, 175, height, "#235160");
      pine(x + dx - 4, 176, height * .78, "#246268");
    }
  }
  rect("#22515a", 0, 167, 360, 15);
  for (let i = 0; i < 65; i++) {
    const x = (i * 43 + 400 - drift * .62 % 400) % 400 - 20;
    rect(i % 2 ? "#337572" : "#286664", x, 160 + i % 12, 14, 12);
    if (i % 5 === 0) rect("#ffc669", x, 165, 3, 3);
  }
  rect("#613f50", 0, floor, 360, 40);
  rect("#ffd589", 0, floor, 360, 5);
  rect("#d98252", 0, floor + 5, 360, 8);
  for (let i = 0; i < 40; i++) {
    const x = (i * 37 + 400 - distance % 400) % 400 - 20;
    rect("#a95648", x, 190 + i % 5, 14, 4 + i % 6);
    rect("#87505a", x + 3, 204 + i % 9, 6, 3);
  }
  if (!reduced) {
    // Dusk falls over the landscape every 400 metres. Keep the track bright.
    const dusk = (1 - Math.cos(distance * Math.PI / 2000)) / 2;
    ctx.globalAlpha = dusk * .72;
    rect("#142450", 0, 0, 360, 165);
    ctx.globalAlpha = dusk;
    for (let i = 0; i < 36; i++) {
      rect("#fff4d5", i * 71 % 360, 5 + i * 37 % 48, i % 3 ? 1 : 2, 1);
    }
    ctx.globalAlpha = 1;
    if (distance && !trail.altitude) {
      for (let i = 0; i < 4; i++) {
        const age = (distance + i * 11) % 44;
        rect("#ffdfa1", 53 - age, floor - 3 - age * .18, 3, 2);
      }
    }
  }
  rect("#733f4855", 48, floor, 36, 3);
  for (const item of trail.obstacles) {
    const x = Math.round(item.x);
    const y = floor - item.height;
    const right = x + item.width;
    if (item.star) {
      ctx.save();
      ctx.translate(x + item.width / 2, floor - 82);
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const a = i * Math.PI / 5 - Math.PI / 2;
        const radius = i % 2 ? 5 : 10;
        ctx.lineTo(radius * Math.cos(a), radius * Math.sin(a));
      }
      ctx.closePath();
      ctx.strokeStyle = "#994628";
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.fillStyle = "#ffdc45";
      ctx.fill();
      rect("#fffacd", -2, -3, 3, 3);
      ctx.restore();
    }
    if (item.passed) continue;
    if (item.kind === "rock") {
      shape("#382e4c", x - 2, floor, x + 2, y + 7, x + 10, y, right - 4, y + 2, right + 2, floor);
      shape("#9985aa", x, floor - 3, x + 4, y + 7, x + 11, y + 2, right - 5, y + 4, right - 10, y + 8);
      shape("#645779", x + 5, floor - 2, right - 9, y + 9, right - 5, y + 6, right - 2, floor - 2);
    } else {
      rect("#42273b", x, y, 22, 29);
      rect("#a94e37", x + 3, y + 5, 15, 23);
      rect("#713241", x + 10, y + 8, 4, 21);
      rect("#ffbf68", x + 2, y + 1, 18, 5);
      line("#9a4735", x + 6, y + 3, 10);
      rect("#391f38", x - 3, floor - 5, 28, 5);
    }
  }
  if (trail.shield) {
    ctx.beginPath();
    ctx.arc(61, floor - 18 - trail.altitude, 25, 0, Math.PI * 2);
    ctx.fillStyle = "#96fafa55";
    ctx.fill();
    ctx.strokeStyle = "#bffffb";
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  drawFox(ctx, trail);
}

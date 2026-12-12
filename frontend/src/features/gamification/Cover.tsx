import { useEffect, useRef } from "react";
import type { Game } from "./games";
import { makeCourt, paintPong } from "./pongCourt";
import { newMatch } from "./pong";
import { newTrail } from "./trail";
import { paintStage } from "./timerArt";
import { paintTrail } from "./trailArt";

function piano(ctx: CanvasRenderingContext2D) {
  ctx.scale(2, 2);
  const sky = ctx.createLinearGradient(0, 0, 330, 236);
  sky.addColorStop(0, "#6050c4");
  sky.addColorStop(.6, "#7474dc");
  sky.addColorStop(1, "#fa99b7");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 360, 236);
  for (let i = 0; i < 44; i++) {
    ctx.fillStyle = "#ffffff9c";
    ctx.beginPath();
    ctx.arc(i * 83 % 360, i * 27 % 190, i % 3 + .3, 0, 2 * Math.PI);
    ctx.fill();
  }
  ctx.save();
  ctx.translate(179, 120);
  ctx.rotate(-.16);
  function key(x: number, y: number, w: number, h: number, color: string) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 5);
    ctx.fill();
  }
  key(-134, -58, 268, 124, "#2a2058");
  for (let i = 0; i < 8; i++) {
    const x = i * 32 - 126;
    key(x, -49, 28, 106, "#b0a5ec");
    key(x, -49, 28, 98, i === 5 ? "#60f5de" : i === 1 ? "#ffb9cf" : "#fffbf6");
  }
  for (const i of [1, 2, 4, 5, 6]) key(i * 32 - 137, -52, 18, 61, "#342965");
  ctx.restore();
  ctx.font = "bold 56px Arial";
  ctx.fillStyle = "#ffdc8a";
  ctx.fillText("♫", 123, 61);
  ctx.fillStyle = "#81ffee";
  ctx.fillText("♪", 291, 54);
}

export default function Cover({ game, elapsedMs }: { game: Game; elapsedMs?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current!.getContext("2d")!;
    ctx.resetTransform();
    if (game === "pong") paintPong(ctx, makeCourt(), 3.64, newMatch(), true);
    if (game === "runner") {
      ctx.scale(2, 2);
      paintTrail(ctx, newTrail(), true);
    }
    if (game === "music") piano(ctx);
    if (game === "tap") {
      ctx.scale(2, 2);
      ctx.fillStyle = "#2a2058";
      ctx.fillRect(0, 0, 360, 236);
      ctx.font = "bold 56px Arial";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const [x, color, label] of [[110, "#6050c4", "1"], [250, "#0b7d6b", "2"]] as const) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x, 118, 58, 0, 2 * Math.PI);
        ctx.fill();
        ctx.fillStyle = "#fff";
        ctx.fillText(label, x, 120);
      }
    }
    if (game === "timer") {
      paintStage(ctx, elapsedMs ?? 10000, 236, 0, elapsedMs !== undefined);
    }
  }, [game, elapsedMs]);
  return <canvas className="game-cover" aria-hidden="true" ref={ref} width={720} height={game === "runner" ? 432 : 472} />;
}

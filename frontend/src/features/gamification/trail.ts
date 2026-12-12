export type Pace = "Tranquil" | "Clàssic";
export type Obstacle = { x: number; width: number; height: number; star: boolean; passed?: boolean; kind: "rock" | "stump" };

export function newTrail() {
  return {
    distance: 0,
    stars: 0,
    shield: false,
    saves: 0,
    altitude: 0,
    velocity: 0,
    queued: 0,
    obstacles: [{ x: 278, width: 23, height: 21, star: true, kind: "rock" }] as Obstacle[],
  };
}
export type Trail = ReturnType<typeof newTrail>;

export function advance(trail: Trail, elapsed: number, pace: Pace) {
  // Scale the entire simulation so the jump covers the same ground at both paces.
  const dt = elapsed * (pace === "Tranquil" ? 0.72 : 1);
  const speed = Math.min(290, 156 + trail.distance / 70);
  const move = speed * dt;
  trail.distance += move;
  if (trail.queued > 0 && trail.altitude === 0) {
    trail.velocity = 355;
    trail.queued = 0;
  }
  trail.queued = Math.max(0, trail.queued - dt);
  trail.velocity -= 940 * dt;
  trail.altitude = Math.max(0, trail.altitude + trail.velocity * dt);
  if (!trail.altitude) trail.velocity = 0;

  // Leave the tail, ears and the outer edges of the rocks outside the hitbox.
  for (const obstacle of trail.obstacles) {
    obstacle.x -= move;
    const center = obstacle.x + obstacle.width / 2;
    if (obstacle.star && Math.abs(center - 69) < 14 && trail.altitude >= 58) {
      obstacle.star = false;
      trail.stars++;
      if (trail.stars % 3 === 0) trail.shield = true;
    }
    if (!obstacle.passed && obstacle.x < 81 && obstacle.x + obstacle.width > 62 &&
        trail.altitude < obstacle.height - 4) {
      if (!trail.shield) return false;
      trail.shield = false;
      trail.saves++;
      obstacle.passed = true;
    }
  }
  const last = trail.obstacles[trail.obstacles.length - 1];
  if (last.x < 360) {
    const stump = Math.random() < 0.46;
    // A jump lasts 0.75 s. Even at top speed there is time to land and jump again.
    trail.obstacles.push({
      x: last.x + Math.max(212, speed * 1.18) + Math.random() * 105,
      width: stump ? 22 : 26,
      height: stump ? 29 : 19,
      star: true,
      kind: stump ? "stump" : "rock",
    });
  }
  if (trail.obstacles[0].x < -40) trail.obstacles.shift();
  return true;
}

/* Pure 2D geometry helpers used for rotation-aware objects. */

export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;

export function normalizeDegrees(deg) {
  let d = Number(deg) || 0;
  d %= 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return Math.abs(d) < 1e-8 ? 0 : d;
}

export function rotateVector(x, y, deg) {
  const r = deg * DEG2RAD;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}

export function rotatePoint(x, y, cx, cy, deg) {
  if (!deg) return { x, y };
  const v = rotateVector(x - cx, y - cy, deg);
  return { x: cx + v.x, y: cy + v.y };
}

export function angleDegrees(cx, cy, x, y) {
  return Math.atan2(y - cy, x - cx) * RAD2DEG;
}

export function snapDegrees(value, step = 15) {
  return Math.round(value / step) * step;
}

export function pointInPolygon(x, y, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i];
    const b = polygon[j];
    const intersects =
      a.y > y !== b.y > y &&
      x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y || 1e-9) + a.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

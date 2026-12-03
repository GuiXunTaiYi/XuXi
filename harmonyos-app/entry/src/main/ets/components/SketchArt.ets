import { Season } from '../core/season';

function strokeCircle(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();
}

function strokeLine(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number): void {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function strokeSnowflake(ctx: CanvasRenderingContext2D, cx: number, cy: number, half: number): void {
  const dx = half * 0.866;
  const dy = half * 0.5;
  ctx.beginPath();
  ctx.moveTo(cx, cy - half);
  ctx.lineTo(cx, cy + half);
  ctx.moveTo(cx - dx, cy - dy);
  ctx.lineTo(cx + dx, cy + dy);
  ctx.moveTo(cx + dx, cy - dy);
  ctx.lineTo(cx - dx, cy + dy);
  ctx.stroke();
}

function strokeWave(ctx: CanvasRenderingContext2D, x0: number, y0: number, segments: number): void {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  let x = x0;
  for (let i = 0; i < segments; i++) {
    const dir = i % 2 === 0 ? -6 : 6;
    ctx.bezierCurveTo(x + 8, y0 + dir, x + 16, y0 + dir, x + 24, y0);
    x += 24;
  }
  ctx.stroke();
}

/**
 * Draw Claude's 150x62 single-line seasonal sketch using native Canvas path commands
 * (avoiding HarmonyOS Path2D(svgString) physical-pixel scaling mismatch).
 */
export function drawSeasonSketch(
  ctx: CanvasRenderingContext2D, season: Season, width: number, color: string, accent: string = color
): void {
  const scale = width / 150;
  ctx.save();
  ctx.scale(scale, scale);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (season === 'spring') {
    // Main branch
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(6, 54);
    ctx.bezierCurveTo(40, 50, 70, 36, 104, 14);
    ctx.stroke();

    // Twigs
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(52, 44);
    ctx.bezierCurveTo(56, 36, 62, 32, 70, 31);
    ctx.moveTo(82, 28);
    ctx.bezierCurveTo(84, 20, 90, 16, 97, 16);
    ctx.stroke();

    // Accent blossom
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.6;
    strokeCircle(ctx, 70, 31, 4.5);

    // Secondary blossoms
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.4;
    strokeCircle(ctx, 97, 16, 4);
    strokeCircle(ctx, 40, 48, 3.5);

    // Two small birds
    ctx.beginPath();
    ctx.moveTo(118, 22);
    ctx.lineTo(124, 26);
    ctx.lineTo(130, 22);
    ctx.stroke();

    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(130, 36);
    ctx.lineTo(134, 39);
    ctx.lineTo(138, 36);
    ctx.stroke();
  } else if (season === 'summer') {
    // Accent sun disc
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.6;
    strokeCircle(ctx, 44, 24, 10);

    // 8 sun rays
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.4;
    strokeLine(ctx, 44, 6, 44, 11);
    strokeLine(ctx, 44, 37, 44, 42);
    strokeLine(ctx, 26, 24, 31, 24);
    strokeLine(ctx, 57, 24, 62, 24);
    strokeLine(ctx, 31, 11, 34.5, 14.5);
    strokeLine(ctx, 54, 34, 57.5, 37.5);
    strokeLine(ctx, 57, 11, 53.5, 14.5);
    strokeLine(ctx, 34, 34, 30.5, 37.5);

    // Horizon waves
    ctx.lineWidth = 1.6;
    strokeWave(ctx, 70, 44, 3);
    ctx.lineWidth = 1.4;
    strokeWave(ctx, 8, 54, 4);
  } else if (season === 'autumn') {
    // Primary accent leaf
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(30, 14);
    ctx.bezierCurveTo(44, 14, 52, 26, 46, 40);
    ctx.bezierCurveTo(32, 40, 24, 28, 30, 14);
    ctx.closePath();
    ctx.stroke();
    ctx.lineWidth = 1.2;
    strokeLine(ctx, 30, 14, 46, 40);

    // Secondary leaf
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(86, 28);
    ctx.bezierCurveTo(96, 26, 104, 34, 100, 46);
    ctx.bezierCurveTo(90, 48, 82, 40, 86, 28);
    ctx.closePath();
    ctx.stroke();
    ctx.lineWidth = 1.1;
    strokeLine(ctx, 86, 28, 100, 46);

    // Wind ribbons
    ctx.beginPath();
    ctx.moveTo(120, 30);
    ctx.bezierCurveTo(126, 31, 130, 30, 136, 27);
    ctx.stroke();

    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(112, 16);
    ctx.bezierCurveTo(120, 18, 126, 16, 134, 12);
    ctx.moveTo(58, 52);
    ctx.bezierCurveTo(68, 54, 78, 52, 88, 48);
    ctx.stroke();
  } else {
    // Winter pine tree + trunk
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(40, 8);
    ctx.lineTo(28, 26);
    ctx.lineTo(35, 26);
    ctx.lineTo(24, 42);
    ctx.lineTo(33, 42);
    ctx.lineTo(20, 54);
    ctx.lineTo(60, 54);
    ctx.lineTo(47, 42);
    ctx.lineTo(56, 42);
    ctx.lineTo(45, 26);
    ctx.lineTo(52, 26);
    ctx.closePath();
    ctx.stroke();
    strokeLine(ctx, 40, 54, 40, 58);

    // Snow ground line
    ctx.lineWidth = 1.3;
    strokeLine(ctx, 6, 58, 144, 58);

    // 3 snowflakes
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5;
    strokeSnowflake(ctx, 92, 20, 6);

    ctx.strokeStyle = color;
    ctx.lineWidth = 1.2;
    strokeSnowflake(ctx, 122, 34.5, 4.5);
    ctx.lineWidth = 1.1;
    strokeSnowflake(ctx, 74, 39.5, 3.5);
  }

  ctx.restore();
}

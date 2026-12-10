import type { GenerationParams } from "../types";

/**
 * Stand-in for ComfyUI until the backend is connected: draws a placeholder image
 * that depends on the seed (and on the input image for image to image).
 */

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

const MAX_SIDE = 1024;

export async function renderPlaceholder(
  params: GenerationParams,
  seed: number,
): Promise<{ url: string; width: number; height: number }> {
  const width = params.width;
  const height = params.height;
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d")!;
  const rand = mulberry32(seed);
  const w = canvas.width;
  const h = canvas.height;

  const hue = Math.floor(rand() * 360);
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, `hsl(${hue}, 45%, 18%)`);
  bg.addColorStop(1, `hsl(${(hue + 60) % 360}, 55%, 32%)`);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  ctx.filter = `blur(${Math.round(Math.min(w, h) / 18)}px)`;
  for (let i = 0; i < 9; i++) {
    const r = (0.08 + rand() * 0.25) * Math.min(w, h);
    ctx.fillStyle = `hsla(${(hue + rand() * 140) % 360}, 70%, ${45 + rand() * 25}%, 0.75)`;
    ctx.beginPath();
    ctx.arc(rand() * w, rand() * h, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.filter = "none";

  if (params.inputImage) {
    const img = await loadImage(params.inputImage.url);
    ctx.save();
    ctx.globalAlpha = 1 - params.denoise * 0.85;
    ctx.drawImage(img, 0, 0, w, h);
    ctx.restore();
  }

  const label = params.prompt.trim().split("\n")[0]?.slice(0, 60) || "(empty prompt)";
  ctx.fillStyle = "rgba(0,0,0,0.45)";
  ctx.fillRect(0, h - 56, w, 56);
  ctx.fillStyle = "#fff";
  ctx.font = "600 16px 'Segoe UI', sans-serif";
  ctx.fillText(`PREVIEW · seed ${seed}`, 16, h - 32);
  ctx.font = "13px 'Segoe UI', sans-serif";
  ctx.fillStyle = "rgba(255,255,255,0.8)";
  ctx.fillText(label, 16, h - 12);

  return { url: canvas.toDataURL("image/png"), width, height };
}

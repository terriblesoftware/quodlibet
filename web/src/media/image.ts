import { clampRect, type ImageEdit, outputSize, rotatedSize, type Size } from "./geometry";

export async function decodeImage(file: Blob): Promise<ImageBitmap> {
  return await createImageBitmap(file, { imageOrientation: "from-image" });
}

/** Lossless sources stay lossless; everything else becomes high-quality WebP. */
export function outputMime(sourceMime: string): string {
  return sourceMime === "image/png" ? "image/png" : "image/webp";
}

/** Applies an edit (rotate → flip → crop → downscale) and encodes the result. */
export async function renderImage(
  bitmap: ImageBitmap,
  edit: ImageEdit,
  mime: string,
): Promise<{ blob: Blob } & Size> {
  const src = { w: bitmap.width, h: bitmap.height };
  const rot = rotatedSize(src, edit.rotate);

  // Pass 1: rotation and flips, in the rotated frame.
  const oriented = new OffscreenCanvas(rot.w, rot.h);
  const o = oriented.getContext("2d");
  if (!o) throw new Error("2D canvas unavailable");
  o.translate(rot.w / 2, rot.h / 2);
  o.scale(edit.flipH ? -1 : 1, edit.flipV ? -1 : 1);
  o.rotate((edit.rotate * Math.PI) / 180);
  o.drawImage(bitmap, -src.w / 2, -src.h / 2);

  // Pass 2: crop and downscale.
  const crop = edit.crop ? clampRect(edit.crop, rot) : { x: 0, y: 0, w: rot.w, h: rot.h };
  const out = outputSize(edit, src);
  const canvas = new OffscreenCanvas(out.w, out.h);
  const c = canvas.getContext("2d");
  if (!c) throw new Error("2D canvas unavailable");
  c.imageSmoothingQuality = "high";
  c.drawImage(oriented, crop.x, crop.y, crop.w, crop.h, 0, 0, out.w, out.h);

  const blob = await canvas.convertToBlob({ type: mime, quality: 0.92 });
  return { blob, ...out };
}

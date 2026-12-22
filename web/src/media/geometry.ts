// Pure image geometry for the crop/rotate/resize editor.

export type Rotation = 0 | 90 | 180 | 270;
export type Rect = { x: number; y: number; w: number; h: number };
export type Size = { w: number; h: number };

/** Edits are applied in this order: rotate, flip (in the rotated frame), crop, downscale. */
export type ImageEdit = {
  rotate: Rotation;
  flipH: boolean;
  flipV: boolean;
  /** In the rotated frame's pixel coordinates; null keeps everything. */
  crop: Rect | null;
  /** Longest side of the output, or null to keep the size. */
  maxDim: number | null;
};

export const IDENTITY_EDIT: ImageEdit = {
  rotate: 0,
  flipH: false,
  flipV: false,
  crop: null,
  maxDim: null,
};

export function isIdentity(e: ImageEdit, src: Size): boolean {
  const fullCrop =
    e.crop === null ||
    (e.crop.x === 0 && e.crop.y === 0 && e.crop.w === src.w && e.crop.h === src.h);
  const noResize = e.maxDim === null || e.maxDim >= Math.max(src.w, src.h);
  return e.rotate === 0 && !e.flipH && !e.flipV && fullCrop && noResize;
}

export function rotatedSize(s: Size, r: Rotation): Size {
  return r === 90 || r === 270 ? { w: s.h, h: s.w } : s;
}

export function rotateBy(r: Rotation, delta: 90 | -90): Rotation {
  return ((((r + delta) % 360) + 360) % 360) as Rotation;
}

/** Clamps a rect into `bounds` with integer coordinates and at least 1×1 px. */
export function clampRect(r: Rect, bounds: Size): Rect {
  const x = Math.round(Math.max(0, Math.min(r.x, bounds.w - 1)));
  const y = Math.round(Math.max(0, Math.min(r.y, bounds.h - 1)));
  const w = Math.round(Math.max(1, Math.min(r.w, bounds.w - x)));
  const h = Math.round(Math.max(1, Math.min(r.h, bounds.h - y)));
  return { x, y, w, h };
}

/** The largest rect with the given aspect ratio (w/h), centered in `bounds`. */
export function centeredAspect(bounds: Size, aspect: number): Rect {
  let w = bounds.w;
  let h = w / aspect;
  if (h > bounds.h) {
    h = bounds.h;
    w = h * aspect;
  }
  return clampRect({ x: (bounds.w - w) / 2, y: (bounds.h - h) / 2, w, h }, bounds);
}

/** Final output size after crop and the optional downscale. */
export function outputSize(e: ImageEdit, src: Size): Size {
  const rotated = rotatedSize(src, e.rotate);
  const c = e.crop ? clampRect(e.crop, rotated) : { x: 0, y: 0, ...rotated };
  const scale = e.maxDim === null ? 1 : Math.min(1, e.maxDim / Math.max(c.w, c.h));
  return { w: Math.max(1, Math.round(c.w * scale)), h: Math.max(1, Math.round(c.h * scale)) };
}

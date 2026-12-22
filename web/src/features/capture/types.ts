// Types and pure helpers of the capture pipeline. Kept apart from pipeline.ts so that the
// heavy media code (Mediabunny) is only loaded when a file is actually captured.
import type { ImageEdit, Rect, Rotation } from "../../media/geometry";

/** How a file is captured: as editable media, or kept as-is as a file attachment. */
export type CaptureKind = "image" | "audio" | "video" | "file";

export function unreachable(x: never): never {
  throw new Error(`unreachable: ${JSON.stringify(x)}`);
}

export function kindOf(file: File): CaptureKind {
  const top = file.type.split("/")[0];
  return top === "image" || top === "audio" || top === "video" ? top : "file";
}

export type Probe =
  | { kind: "image"; file: File; bitmap: ImageBitmap; width: number; height: number }
  /** `peaks` are fine enough to cut segments from (see `slicePeaks`). */
  | { kind: "audio"; file: File; durationMs: number; peaks: Uint8Array }
  | { kind: "video"; file: File; durationMs: number; width: number; height: number }
  | { kind: "file"; file: File };

export type VideoTransform = {
  rotate: Rotation;
  flip: boolean;
  crop: Rect | null;
  maxDim: number | null;
};

export type Edit =
  | { kind: "image"; edit: ImageEdit }
  /** Milliseconds into the source; `splits` cut the kept range into several blocks. */
  | { kind: "audio"; start: number; end: number; splits: readonly number[] }
  | { kind: "video"; start: number; end: number; transform: VideoTransform };

export type Piece =
  | {
      kind: "image";
      blob: Blob;
      mime: string;
      width: number;
      height: number;
      /** A small version, for the board. */
      thumb: Blob | null;
    }
  | { kind: "audio"; blob: Blob; mime: string; durationMs: number; peaks: Uint8Array }
  | {
      kind: "video";
      blob: Blob;
      mime: string;
      durationMs: number;
      width: number;
      height: number;
      poster: Blob;
    }
  | { kind: "file"; blob: Blob; name: string; mime: string; size: number };

/** Segment boundaries (ms) of an audio edit: [start, ...splits, end], sorted and deduplicated. */
export function audioSegments(e: Extract<Edit, { kind: "audio" }>): [number, number][] {
  const cuts = [...new Set(e.splits)].filter((s) => s > e.start && s < e.end).sort((a, b) => a - b);
  const points = [e.start, ...cuts, e.end];
  return points.slice(1).map((end, i) => [points[i] ?? e.start, end]);
}

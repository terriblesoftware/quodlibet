// The effectful steps of capturing a file into a block. The capture machine orchestrates
// them; keeping them here keeps the machine pure and testable with fakes.

import type { BlobHash, BlockContent, VaultId } from "../../api/types";
import { uploadBlob } from "../../api/upload";
import { type AvEdit, probeAv, renderAv } from "../../media/av";
import {
  IDENTITY_EDIT,
  type ImageEdit,
  isIdentity,
  outputSize,
  rotatedSize,
} from "../../media/geometry";
import { decodeImage, outputMime, renderImage } from "../../media/image";
import { channelsOf, computePeaks, decodeAudio, PEAK_BUCKETS, slicePeaks } from "../../media/peaks";
import { capturePoster } from "../../media/poster";
import { audioSegments, type Edit, kindOf, type Piece, type Probe, unreachable } from "./types";

export type { Edit, Piece, Probe };

type Opts = { signal: AbortSignal; onProgress: (fraction: number) => void };

export async function probe(file: File): Promise<Probe> {
  try {
    return await probeMedia(file);
  } catch {
    // Media this browser can't decode (or a non-media file) is still kept, as a file.
    return { kind: "file", file };
  }
}

async function probeMedia(file: File): Promise<Probe> {
  const kind = kindOf(file);
  switch (kind) {
    case "image": {
      const bitmap = await decodeImage(file);
      return { kind, file, bitmap, width: bitmap.width, height: bitmap.height };
    }
    case "audio": {
      const buffer = await decodeAudio(file);
      return {
        kind,
        file,
        durationMs: Math.max(1, Math.round(buffer.duration * 1000)),
        // Finer than what is stored, so that split clips still get a detailed waveform.
        peaks: computePeaks(channelsOf(buffer), 10 * PEAK_BUCKETS),
      };
    }
    case "video": {
      const p = await probeAv(file);
      if (!p.video) throw new Error("the file has no video track");
      return {
        kind,
        file,
        durationMs: Math.max(1, p.durationMs),
        width: p.video.width,
        height: p.video.height,
      };
    }
    case "file":
      return { kind, file };
  }
}

/** Images much wider than this get a thumbnail of this width (a card at 2x pixel density). */
const THUMB_WIDTH = 800;

async function thumbnail(
  p: Extract<Probe, { kind: "image" }>,
  edit: ImageEdit,
  original: Blob,
): Promise<Blob | null> {
  const size = outputSize(edit, { w: p.width, h: p.height });
  // A thumbnail of an animation would stand still.
  if (size.w <= THUMB_WIDTH * 1.25 || p.file.type === "image/gif") return null;
  const maxDim = Math.round((Math.max(size.w, size.h) * THUMB_WIDTH) / size.w);
  const { blob } = await renderImage(p.bitmap, { ...edit, maxDim }, "image/webp");
  return blob.size < original.size ? blob : null;
}

/**
 * MediaRecorder streams its output, without the duration and index that players need to seek.
 * Rewrites the container with them (the audio itself is copied).
 */
export async function seekable(recording: Blob): Promise<Blob> {
  try {
    const { durationMs } = await probeAv(recording);
    return (await renderAv(recording, { start: 0, end: durationMs / 1000 })).blob;
  } catch {
    // Still playable, just not as comfortably.
    return recording;
  }
}

async function videoPiece(blob: Blob, mime: string, durationMs: number): Promise<Piece> {
  const poster = await capturePoster(blob, Math.min(0.5, durationMs / 2000));
  return {
    kind: "video",
    blob,
    mime,
    durationMs,
    width: poster.width,
    height: poster.height,
    poster: poster.blob,
  };
}

/** Applies the edit (if any) and returns the pieces to upload, one per block. */
export async function render(p: Probe, edit: Edit | null, opts: Opts): Promise<Piece[]> {
  switch (p.kind) {
    case "file":
      return [
        {
          kind: "file",
          blob: p.file,
          name: p.file.name || "untitled",
          mime: p.file.type || "application/octet-stream",
          size: p.file.size,
        },
      ];
    case "image": {
      const e = edit?.kind === "image" ? edit.edit : null;
      if (e === null || isIdentity(e, { w: p.width, h: p.height })) {
        return [
          {
            kind: "image",
            blob: p.file,
            mime: p.file.type,
            width: p.width,
            height: p.height,
            thumb: await thumbnail(p, IDENTITY_EDIT, p.file),
          },
        ];
      }
      const mime = outputMime(p.file.type);
      const out = await renderImage(p.bitmap, e, mime);
      const thumb = await thumbnail(p, e, out.blob);
      return [{ kind: "image", blob: out.blob, mime, width: out.w, height: out.h, thumb }];
    }
    case "audio": {
      const e = edit?.kind === "audio" ? edit : null;
      const untouched =
        e === null || (e.start <= 0 && e.end >= p.durationMs && e.splits.length === 0);
      if (untouched) {
        return [
          {
            kind: "audio",
            blob: p.file,
            mime: p.file.type,
            durationMs: p.durationMs,
            peaks: slicePeaks(p.peaks, 0, 1),
          },
        ];
      }
      const segments = audioSegments(e);
      const pieces: Piece[] = [];
      for (const [i, [start, end]] of segments.entries()) {
        const out = await renderAv(
          p.file,
          { start: start / 1000, end: end / 1000 },
          {
            signal: opts.signal,
            onProgress: (f) => opts.onProgress((i + f) / segments.length),
          },
        );
        pieces.push({
          kind: "audio",
          blob: out.blob,
          mime: out.mime,
          durationMs: Math.max(1, (await probeAv(out.blob)).durationMs),
          peaks: slicePeaks(p.peaks, start / p.durationMs, end / p.durationMs),
        });
      }
      return pieces;
    }
    case "video": {
      const e = edit?.kind === "video" ? edit : null;
      const t = e?.transform;
      const transformed =
        t !== undefined && (t.rotate !== 0 || t.flip || t.crop !== null || t.maxDim !== null);
      const trimmed = e !== null && (e.start > 0 || e.end < p.durationMs);
      if (e === null || (!transformed && !trimmed)) {
        return [await videoPiece(p.file, p.file.type, p.durationMs)];
      }
      const av: AvEdit = { start: e.start / 1000, end: e.end / 1000 };
      if (t && transformed) {
        const src = { w: p.width, h: p.height };
        const size = outputSize(
          { rotate: t.rotate, flipH: t.flip, flipV: false, crop: t.crop, maxDim: t.maxDim },
          src,
        );
        const rotated = rotatedSize(src, t.rotate);
        const resized = size.w !== (t.crop?.w ?? rotated.w) || size.h !== (t.crop?.h ?? rotated.h);
        av.video = { rotate: t.rotate, flip: t.flip, crop: t.crop, size: resized ? size : null };
      }
      const out = await renderAv(p.file, av, opts);
      const info = await probeAv(out.blob);
      return [await videoPiece(out.blob, out.mime, Math.max(1, info.durationMs))];
    }
  }
}

/** Uploads every blob of the pieces and returns the corresponding block contents. */
export async function upload(
  vault: VaultId,
  pieces: readonly Piece[],
  opts: Opts,
): Promise<BlockContent[]> {
  const jobs: { blob: Blob; mime: string }[] = [];
  for (const p of pieces) {
    // Files are stored as opaque bytes whatever they claim to be; their type lives in the block.
    jobs.push({ blob: p.blob, mime: p.kind === "file" ? "application/octet-stream" : p.mime });
    if (p.kind === "image" && p.thumb) jobs.push({ blob: p.thumb, mime: "image/webp" });
    if (p.kind === "audio")
      jobs.push({ blob: new Blob([p.peaks.slice()]), mime: "application/octet-stream" });
    if (p.kind === "video") jobs.push({ blob: p.poster, mime: "image/webp" });
  }
  const total = jobs.reduce((n, j) => n + j.blob.size, 0) || 1;
  let done = 0;
  const hashes: BlobHash[] = [];
  for (const job of jobs) {
    const res = await uploadBlob(vault, job.blob, job.mime, {
      signal: opts.signal,
      onProgress: ({ loaded }) => opts.onProgress((done + loaded) / total),
    });
    done += job.blob.size;
    hashes.push(res.hash);
  }

  let i = 0;
  const next = () => {
    const h = hashes[i++];
    if (h === undefined) throw new Error("upload bookkeeping mismatch");
    return h;
  };
  return pieces.map((p): BlockContent => {
    switch (p.kind) {
      case "image":
        return {
          kind: "image",
          blob: next(),
          width: p.width,
          height: p.height,
          thumb: p.thumb && next(),
        };
      case "audio":
        return { kind: "audio", blob: next(), duration_ms: p.durationMs, peaks: next() };
      case "video":
        return {
          kind: "video",
          blob: next(),
          duration_ms: p.durationMs,
          width: p.width,
          height: p.height,
          poster: next(),
        };
      case "file":
        return { kind: "file", blob: next(), name: p.name, mime: p.mime, size: p.size };
      default:
        return unreachable(p);
    }
  });
}

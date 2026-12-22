// Audio/video probing and editing with Mediabunny (WebCodecs). Packets are copied without
// re-encoding whenever the edit allows it (e.g. a plain audio trim).
import {
  AdtsOutputFormat,
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  type ConversionVideoOptions,
  FlacOutputFormat,
  Input,
  MkvOutputFormat,
  Mp3OutputFormat,
  Mp4OutputFormat,
  OggOutputFormat,
  Output,
  type OutputFormat,
  WavOutputFormat,
  WebMOutputFormat,
} from "mediabunny";
import type { Rect, Rotation } from "./geometry";

export type AvProbe = {
  durationMs: number;
  /** Display size (rotation metadata applied), if there is a video track. */
  video: { width: number; height: number } | null;
  hasAudio: boolean;
};

function openInput(file: Blob): Input {
  return new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
}

export async function probeAv(file: Blob): Promise<AvProbe> {
  const input = openInput(file);
  try {
    const [duration, video, audio] = await Promise.all([
      input.computeDuration(),
      input.getPrimaryVideoTrack(),
      input.getPrimaryAudioTrack(),
    ]);
    const size = video
      ? { width: await video.getDisplayWidth(), height: await video.getDisplayHeight() }
      : null;
    return { durationMs: Math.round(duration * 1000), video: size, hasAudio: audio !== null };
  } finally {
    input.dispose();
  }
}

/**
 * Output containers to try, best first. The input's own comes first, because then the codec can
 * often be copied. But an edit may need encoding, and browsers can't encode everything (MP3 and
 * FLAC never, AAC not everywhere).
 */
function outputFormatsFor(mime: string): OutputFormat[] {
  // Opus and VP9 can be encoded by all modern browsers.
  const webm = new WebMOutputFormat();
  const essence = mime.split(";")[0]?.trim().toLowerCase() ?? "";
  switch (essence) {
    case "audio/mpeg":
      return [new Mp3OutputFormat(), webm];
    case "audio/ogg":
    case "application/ogg":
      return [new OggOutputFormat(), webm];
    case "audio/wav":
    case "audio/x-wav":
    case "audio/wave":
      return [new WavOutputFormat(), webm];
    case "audio/flac":
    case "audio/x-flac":
      // Larger, but still lossless.
      return [new FlacOutputFormat(), new WavOutputFormat(), webm];
    case "audio/aac":
      return [new AdtsOutputFormat(), webm];
    case "video/x-matroska":
      return [new MkvOutputFormat(), webm];
    case "audio/mp4":
    case "audio/x-m4a":
    case "video/mp4":
    case "video/quicktime":
      return [new Mp4OutputFormat(), webm];
    default:
      return [webm];
  }
}

export type AvEdit = {
  /** Seconds into the source. */
  start: number;
  end: number;
  /** Applied in order rotate → flip → crop (in the rotated frame) → resize to `size`. */
  video?: {
    rotate: Rotation;
    flip: boolean;
    crop: Rect | null;
    size: { w: number; h: number } | null;
  };
};

export type AvResult = { blob: Blob; mime: string };

export async function renderAv(
  file: Blob,
  edit: AvEdit,
  opts: { signal?: AbortSignal; onProgress?: (fraction: number) => void } = {},
): Promise<AvResult> {
  const input = openInput(file);
  try {
    let video: ConversionVideoOptions | undefined;
    if (edit.video) {
      const v = edit.video;
      video = { rotate: v.rotate, flip: v.flip };
      if (v.crop) video.crop = { left: v.crop.x, top: v.crop.y, width: v.crop.w, height: v.crop.h };
      if (v.size) {
        // Most encoders need even dimensions.
        video.width = Math.max(2, v.size.w - (v.size.w % 2));
        video.height = Math.max(2, v.size.h - (v.size.h % 2));
        video.fit = "fill";
      }
    }

    const attempt = async (format: OutputFormat) => {
      const output = new Output({ format, target: new BufferTarget() });
      const conversion = await Conversion.init({
        input,
        output,
        trim: { start: edit.start, end: edit.end },
        ...(video ? { video } : {}),
        showWarnings: false,
      });
      // (A conversion that loses one of the tracks still counts as valid.)
      const lost = conversion.discardedTracks.filter((t) => t.track.type !== "subtitle");
      return { format, output, conversion, lost };
    };
    const reasons = new Set<string>();
    let usable: Awaited<ReturnType<typeof attempt>> | null = null;
    for (const format of outputFormatsFor(await input.getMimeType())) {
      const a = await attempt(format);
      if (a.conversion.isValid && a.lost.length === 0) {
        usable = a;
        break;
      }
      for (const t of a.lost) reasons.add(t.reason);
      await a.conversion.cancel();
    }
    if (!usable) {
      throw new Error(`this file can't be edited in the browser (${[...reasons].join(", ")})`);
    }
    const { format, output, conversion } = usable;
    if (opts.onProgress) conversion.onProgress = (p) => opts.onProgress?.(p);
    const abort = () => void conversion.cancel();
    opts.signal?.addEventListener("abort", abort, { once: true });
    try {
      await conversion.execute();
    } finally {
      opts.signal?.removeEventListener("abort", abort);
    }
    const buffer = output.target.buffer;
    if (!buffer) throw new Error("conversion produced no output");
    // The generic type of Ogg files doesn't say that it's audio, which the server insists on.
    const mime = format.mimeType === "application/ogg" ? "audio/ogg" : format.mimeType;
    return { blob: new Blob([buffer], { type: mime }), mime };
  } finally {
    input.dispose();
  }
}

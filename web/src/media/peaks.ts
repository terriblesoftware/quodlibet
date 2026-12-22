// Waveform peaks.
//
// Wire format (the `peaks` blob of an audio block): raw bytes, one per bucket, each the
// maximum absolute sample value in that bucket across all channels, scaled to 0..=255.
// Buckets evenly divide the block's duration.
export const PEAK_BUCKETS = 1200;

export function computePeaks(
  channels: readonly Float32Array[],
  buckets = PEAK_BUCKETS,
): Uint8Array {
  const length = channels[0]?.length ?? 0;
  const out = new Uint8Array(Math.max(1, Math.min(buckets, length)));
  if (length === 0) return out;
  const per = length / out.length;
  for (let b = 0; b < out.length; b++) {
    const from = Math.floor(b * per);
    const to = Math.max(from + 1, Math.floor((b + 1) * per));
    let max = 0;
    for (const ch of channels) {
      for (let i = from; i < to && i < length; i++) {
        const v = Math.abs(ch[i] ?? 0);
        if (v > max) max = v;
      }
    }
    out[b] = Math.min(255, Math.round(max * 255));
  }
  return out;
}

/** Peaks for the time range [startFrac, endFrac) of `peaks`, resampled to `buckets`. */
export function slicePeaks(
  peaks: Uint8Array,
  startFrac: number,
  endFrac: number,
  buckets = PEAK_BUCKETS,
): Uint8Array {
  const n = peaks.length;
  const s = Math.max(0, Math.min(1, startFrac)) * n;
  const e = Math.max(0, Math.min(1, endFrac)) * n;
  const span = Math.max(0, e - s);
  const count = Math.max(1, Math.min(buckets, Math.ceil(span)));
  const out = new Uint8Array(count);
  for (let b = 0; b < count; b++) {
    const from = Math.floor(s + (b * span) / count);
    const to = Math.max(from + 1, Math.floor(s + ((b + 1) * span) / count));
    let max = 0;
    for (let i = from; i < to && i < n; i++) max = Math.max(max, peaks[i] ?? 0);
    out[b] = max;
  }
  return out;
}

/** Decodes a whole audio file to PCM. */
export async function decodeAudio(file: Blob): Promise<AudioBuffer> {
  const bytes = await file.arrayBuffer();
  // A 1-frame offline context can decode without touching audio hardware or autoplay policy.
  const ctx = new OfflineAudioContext(1, 1, 44_100);
  return await ctx.decodeAudioData(bytes);
}

export function channelsOf(buffer: AudioBuffer): Float32Array[] {
  return Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
}

/** Grabs one frame of a video as a WebP image, using the browser's own decoder. */
export async function capturePoster(
  file: Blob,
  atSeconds: number,
): Promise<{ blob: Blob; width: number; height: number }> {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve();
      video.onerror = () => reject(new Error("the browser can't decode this video"));
      video.src = url;
    });
    await new Promise<void>((resolve) => {
      video.onseeked = () => resolve();
      video.currentTime = Math.min(Math.max(0, atSeconds), Math.max(0, video.duration - 0.05) || 0);
    });
    const w = video.videoWidth;
    const h = video.videoHeight;
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas unavailable");
    ctx.drawImage(video, 0, 0, w, h);
    return {
      blob: await canvas.convertToBlob({ type: "image/webp", quality: 0.85 }),
      width: w,
      height: h,
    };
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

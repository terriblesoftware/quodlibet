// Shows a source (image bitmap or the current video frame) rotated/flipped, with a draggable
// crop rectangle in the rotated frame's pixel coordinates.
import { createEffect, createSignal, onCleanup, onMount, Show } from "solid-js";
import { clampRect, type Rect, type Rotation, rotatedSize, type Size } from "../../media/geometry";

const PREVIEW_MAX = 1600;
const HANDLE_PX = 14;
/** For fingers. */
const HANDLE_TOUCH_PX = 26;
const MIN_PX = 8;

type Drag =
  | { mode: "move"; startX: number; startY: number; rect: Rect }
  | { mode: "resize"; anchorX: number; anchorY: number }
  | { mode: "new"; anchorX: number; anchorY: number };

export function CropCanvas(props: {
  source: CanvasImageSource;
  size: Size;
  rotate: Rotation;
  flipH: boolean;
  flipV: boolean;
  crop: Rect | null;
  /** Width / height, or null for free-form. */
  aspect: number | null;
  onCrop: (r: Rect | null) => void;
  /** Bump to redraw (e.g. when a video frame changes). */
  frame?: number;
}) {
  let canvas!: HTMLCanvasElement;
  const [displayScale, setDisplayScale] = createSignal(1);
  const rot = () => rotatedSize(props.size, props.rotate);

  const draw = () => {
    const r = rot();
    const scale = Math.min(1, PREVIEW_MAX / Math.max(r.w, r.h));
    canvas.width = Math.round(r.w * scale);
    canvas.height = Math.round(r.h * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.scale((props.flipH ? -1 : 1) * scale, (props.flipV ? -1 : 1) * scale);
    ctx.rotate((props.rotate * Math.PI) / 180);
    ctx.drawImage(props.source, -props.size.w / 2, -props.size.h / 2, props.size.w, props.size.h);
  };

  createEffect(() => {
    void [props.source, props.rotate, props.flipH, props.flipV, props.frame];
    draw();
  });

  onMount(() => {
    const ro = new ResizeObserver(() => setDisplayScale(canvas.clientWidth / rot().w || 1));
    ro.observe(canvas);
    onCleanup(() => ro.disconnect());
  });
  createEffect(() => setDisplayScale(canvas.clientWidth / rot().w || 1));

  /** Pointer position in rotated-frame pixels. */
  const toPx = (e: PointerEvent) => {
    const b = canvas.getBoundingClientRect();
    const s = displayScale();
    return { x: (e.clientX - b.left) / s, y: (e.clientY - b.top) / s };
  };

  const fromCorners = (ax: number, ay: number, bx: number, by: number): Rect => {
    let w = Math.abs(bx - ax);
    let h = Math.abs(by - ay);
    if (props.aspect !== null) {
      // Keep the ratio, driven by whichever side the pointer moved further along.
      if (w / props.aspect > h) h = w / props.aspect;
      else w = h * props.aspect;
    }
    const x = bx < ax ? ax - w : ax;
    const y = by < ay ? ay - h : ay;
    return clampRect({ x, y, w: Math.max(MIN_PX, w), h: Math.max(MIN_PX, h) }, rot());
  };

  let drag: Drag | null = null;

  const onPointerDown = (e: PointerEvent) => {
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const p = toPx(e);
    const c = props.crop;
    const tol = (e.pointerType === "touch" ? HANDLE_TOUCH_PX : HANDLE_PX) / displayScale();
    if (c) {
      const corners = [
        { x: c.x, y: c.y, ox: c.x + c.w, oy: c.y + c.h },
        { x: c.x + c.w, y: c.y, ox: c.x, oy: c.y + c.h },
        { x: c.x, y: c.y + c.h, ox: c.x + c.w, oy: c.y },
        { x: c.x + c.w, y: c.y + c.h, ox: c.x, oy: c.y },
      ];
      const hit = corners.find((k) => Math.abs(k.x - p.x) < tol && Math.abs(k.y - p.y) < tol);
      if (hit) {
        drag = { mode: "resize", anchorX: hit.ox, anchorY: hit.oy };
        return;
      }
      if (p.x >= c.x && p.x <= c.x + c.w && p.y >= c.y && p.y <= c.y + c.h) {
        drag = { mode: "move", startX: p.x, startY: p.y, rect: c };
        return;
      }
    }
    drag = { mode: "new", anchorX: p.x, anchorY: p.y };
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!drag) return;
    const p = toPx(e);
    if (drag.mode === "move") {
      const r = drag.rect;
      const b = rot();
      const x = Math.max(0, Math.min(b.w - r.w, r.x + p.x - drag.startX));
      const y = Math.max(0, Math.min(b.h - r.h, r.y + p.y - drag.startY));
      props.onCrop({ ...r, x: Math.round(x), y: Math.round(y) });
    } else {
      props.onCrop(fromCorners(drag.anchorX, drag.anchorY, p.x, p.y));
    }
  };

  const onPointerUp = () => {
    drag = null;
  };

  const style = (r: Rect) => {
    const s = displayScale();
    return {
      left: `${r.x * s}px`,
      top: `${r.y * s}px`,
      width: `${r.w * s}px`,
      height: `${r.h * s}px`,
    };
  };

  return (
    <div
      class="crop-canvas"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <canvas ref={canvas} />
      <Show when={props.crop}>
        {(c) => (
          <div class="crop-rect" style={style(c())}>
            <span class="h nw" />
            <span class="h ne" />
            <span class="h sw" />
            <span class="h se" />
          </div>
        )}
      </Show>
    </div>
  );
}

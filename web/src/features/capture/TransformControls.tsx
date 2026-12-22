import { For } from "solid-js";
import {
  centeredAspect,
  type Rect,
  type Rotation,
  rotateBy,
  type Size,
} from "../../media/geometry";

export const ASPECTS: readonly { label: string; value: number | null }[] = [
  { label: "Free", value: null },
  { label: "1:1", value: 1 },
  { label: "4:3", value: 4 / 3 },
  { label: "3:4", value: 3 / 4 },
  { label: "16:9", value: 16 / 9 },
  { label: "9:16", value: 9 / 16 },
];

export const MAX_DIMS: readonly (number | null)[] = [null, 4096, 2560, 1920, 1280, 720];

export function TransformControls(props: {
  rotated: Size;
  rotate: Rotation;
  onRotate: (r: Rotation) => void;
  flipH: boolean;
  onFlipH: (v: boolean) => void;
  flipV?: boolean;
  onFlipV?: (v: boolean) => void;
  aspect: number | null;
  onAspect: (a: number | null, crop: Rect | null) => void;
  maxDim: number | null;
  onMaxDim: (d: number | null) => void;
  output: Size;
}) {
  return (
    <div class="transform-controls">
      <div class="group">
        <button
          type="button"
          title="Rotate left"
          onClick={() => props.onRotate(rotateBy(props.rotate, -90))}
        >
          ⟲
        </button>
        <button
          type="button"
          title="Rotate right"
          onClick={() => props.onRotate(rotateBy(props.rotate, 90))}
        >
          ⟳
        </button>
        <button
          type="button"
          title="Flip horizontally"
          aria-pressed={props.flipH}
          onClick={() => props.onFlipH(!props.flipH)}
        >
          ⇋
        </button>
        {props.onFlipV && (
          <button
            type="button"
            title="Flip vertically"
            aria-pressed={props.flipV ?? false}
            onClick={() => props.onFlipV?.(!props.flipV)}
          >
            ⇵
          </button>
        )}
      </div>
      <div class="group">
        <For each={ASPECTS}>
          {(a) => (
            <button
              type="button"
              aria-pressed={props.aspect === a.value}
              onClick={() =>
                props.onAspect(
                  a.value,
                  a.value === null ? null : centeredAspect(props.rotated, a.value),
                )
              }
            >
              {a.label}
            </button>
          )}
        </For>
      </div>
      <label class="group">
        <span class="muted">Max size</span>
        <select
          value={props.maxDim === null ? "" : String(props.maxDim)}
          onChange={(e) =>
            props.onMaxDim(e.currentTarget.value ? Number(e.currentTarget.value) : null)
          }
        >
          <For each={MAX_DIMS}>
            {(d) => (
              <option value={d === null ? "" : String(d)}>
                {d === null ? "Original" : `${d}px`}
              </option>
            )}
          </For>
        </select>
      </label>
      <span class="muted mono">
        → {props.output.w}×{props.output.h}
      </span>
    </div>
  );
}

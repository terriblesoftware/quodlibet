import { describe, expect, it } from "vitest";
import {
  centeredAspect,
  clampRect,
  IDENTITY_EDIT,
  isIdentity,
  outputSize,
  rotateBy,
  rotatedSize,
} from "./geometry";

describe("image geometry", () => {
  it("rotates sizes and angles", () => {
    expect(rotatedSize({ w: 4, h: 3 }, 90)).toEqual({ w: 3, h: 4 });
    expect(rotatedSize({ w: 4, h: 3 }, 180)).toEqual({ w: 4, h: 3 });
    expect(rotateBy(0, -90)).toBe(270);
    expect(rotateBy(270, 90)).toBe(0);
  });

  it("clamps rects into bounds", () => {
    expect(clampRect({ x: -5, y: 2.4, w: 100, h: 0 }, { w: 10, h: 10 })).toEqual({
      x: 0,
      y: 2,
      w: 10,
      h: 1,
    });
  });

  it("fits aspect rects", () => {
    expect(centeredAspect({ w: 400, h: 300 }, 1)).toEqual({ x: 50, y: 0, w: 300, h: 300 });
    expect(centeredAspect({ w: 400, h: 300 }, 16 / 9)).toEqual({ x: 0, y: 38, w: 400, h: 225 });
  });

  it("computes output size with crop and downscale", () => {
    const src = { w: 4000, h: 3000 };
    expect(outputSize(IDENTITY_EDIT, src)).toEqual(src);
    expect(outputSize({ ...IDENTITY_EDIT, rotate: 90, maxDim: 2000 }, src)).toEqual({
      w: 1500,
      h: 2000,
    });
    expect(
      outputSize({ ...IDENTITY_EDIT, crop: { x: 0, y: 0, w: 1000, h: 500 }, maxDim: 4000 }, src),
    ).toEqual({
      w: 1000,
      h: 500,
    });
  });

  it("recognizes no-op edits", () => {
    const src = { w: 10, h: 10 };
    expect(isIdentity(IDENTITY_EDIT, src)).toBe(true);
    expect(
      isIdentity({ ...IDENTITY_EDIT, crop: { x: 0, y: 0, w: 10, h: 10 }, maxDim: 10 }, src),
    ).toBe(true);
    expect(isIdentity({ ...IDENTITY_EDIT, flipH: true }, src)).toBe(false);
  });
});

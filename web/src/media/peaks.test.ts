import { describe, expect, it } from "vitest";
import { computePeaks, slicePeaks } from "./peaks";

describe("peaks", () => {
  it("takes the max absolute value per bucket across channels", () => {
    const l = new Float32Array([0, 0.5, -1, 0.25]);
    const r = new Float32Array([0.1, 0, 0, -0.5]);
    expect([...computePeaks([l, r], 2)]).toEqual([128, 255]);
  });

  it("never produces more buckets than samples", () => {
    expect(computePeaks([new Float32Array([0.5])], 100).length).toBe(1);
    expect(computePeaks([], 100).length).toBe(1);
  });

  it("slices and resamples a time range", () => {
    const p = new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80]);
    expect([...slicePeaks(p, 0.5, 1, 4)]).toEqual([50, 60, 70, 80]);
    expect([...slicePeaks(p, 0, 1, 2)]).toEqual([40, 80]);
    expect(slicePeaks(p, 0.5, 0.5).length).toBe(1);
  });
});

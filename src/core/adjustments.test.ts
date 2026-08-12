import { describe, expect, it } from "vitest";
import { applyImageAdjustments, MODE_ADJUSTMENTS } from "./adjustments";

describe("applyImageAdjustments", () => {
  it("leaves photo defaults unchanged", () => {
    const pixels = new Uint8ClampedArray([12, 80, 220, 128]);
    applyImageAdjustments(pixels, MODE_ADJUSTMENTS.photo);
    expect([...pixels]).toEqual([12, 80, 220, 128]);
  });

  it("converts to luminance without changing alpha", () => {
    const pixels = new Uint8ClampedArray([255, 0, 0, 77]);
    applyImageAdjustments(pixels, {
      brightness: 0,
      contrast: 0,
      saturation: 0,
      grayscale: true,
    });
    expect(pixels[0]).toBe(pixels[1]);
    expect(pixels[1]).toBe(pixels[2]);
    expect(pixels[3]).toBe(77);
  });
});

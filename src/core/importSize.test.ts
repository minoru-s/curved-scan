import { describe, expect, it } from "vitest";
import { fitImportSize, MAX_PROCESSING_PIXELS } from "./importSize";

describe("fitImportSize", () => {
  it("keeps an image already inside the processing budget", () => {
    expect(fitImportSize(6000, 4000)).toEqual({
      width: 6000,
      height: 4000,
      downscaled: false,
      scale: 1,
    });
  });

  it("accepts a 50MP image and fits it below 24MP", () => {
    const result = fitImportSize(8192, 6144);

    expect(result.downscaled).toBe(true);
    expect(result.width * result.height).toBeLessThanOrEqual(MAX_PROCESSING_PIXELS);
    expect(result.width / result.height).toBeCloseTo(4 / 3, 3);
    expect(result.width).toBeGreaterThan(5600);
    expect(result.height).toBeGreaterThan(4200);
  });

  it("preserves portrait orientation and validates dimensions", () => {
    const result = fitImportSize(6144, 8192);
    expect(result.height).toBeGreaterThan(result.width);
    expect(result.width * result.height).toBeLessThanOrEqual(MAX_PROCESSING_PIXELS);
    expect(() => fitImportSize(0, 100)).toThrow(/positive integers/u);
    expect(() => fitImportSize(100, 100, 0)).toThrow(/positive integer/u);
  });
});

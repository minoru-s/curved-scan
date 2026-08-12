import { describe, expect, it, vi } from "vitest";
import { createProjectiveGrid } from "./geometry";
import { WarpCancelledError, warpImageData, type ImageDataLike } from "./warp";

function image(width: number, height: number, pixels: number[]): ImageDataLike {
  return { width, height, data: new Uint8ClampedArray(pixels) };
}

function fullGrid(width: number, height: number) {
  return createProjectiveGrid([
    { x: 0, y: 0 },
    { x: width - 1, y: 0 },
    { x: width - 1, y: height - 1 },
    { x: 0, y: height - 1 },
  ]);
}

describe("warpImageData", () => {
  it("preserves an identity-mapped image exactly", () => {
    const source = image(2, 2, [
      255, 0, 0, 255,
      0, 255, 0, 255,
      0, 0, 255, 255,
      255, 255, 255, 255,
    ]);

    const result = warpImageData(source, fullGrid(2, 2), 2, 2);
    expect(result.width).toBe(2);
    expect(result.height).toBe(2);
    expect([...result.data]).toEqual([...source.data]);
  });

  it("bilinearly interpolates the center of an opaque image", () => {
    const source = image(2, 2, [
      0, 0, 0, 255,
      100, 0, 0, 255,
      0, 100, 0, 255,
      100, 100, 100, 255,
    ]);

    const result = warpImageData(source, fullGrid(2, 2), 3, 3);
    expect([...result.data.slice((1 * 3 + 1) * 4, (1 * 3 + 1) * 4 + 4)]).toEqual([
      50, 50, 25, 255,
    ]);
  });

  it("interpolates transparent PNG edges in premultiplied color", () => {
    const source = image(2, 2, [
      255, 0, 0, 255,
      0, 0, 0, 0,
      255, 0, 0, 255,
      0, 0, 0, 0,
    ]);

    const result = warpImageData(source, fullGrid(2, 2), 3, 2);
    expect([...result.data.slice(4, 8)]).toEqual([255, 0, 0, 128]);
  });

  it("can export a bounded tile that exactly matches the full result", () => {
    const sourcePixels = Array.from({ length: 4 * 4 }, (_, index) => [
      index * 7,
      index * 5,
      index * 3,
      255,
    ]).flat();
    const source = image(4, 4, sourcePixels);
    const grid = fullGrid(4, 4);
    const full = warpImageData(source, grid, 7, 7);
    const tile = warpImageData(source, grid, 7, 7, {
      tile: { x: 2, y: 3, width: 3, height: 2 },
    });

    const expected: number[] = [];
    for (let y = 3; y < 5; y += 1) {
      for (let x = 2; x < 5; x += 1) {
        expected.push(...full.data.slice((y * 7 + x) * 4, (y * 7 + x + 1) * 4));
      }
    }
    expect([...tile.data]).toEqual(expected);
  });

  it("samples a selected source crop through the inverse grid", () => {
    const source = image(3, 2, [
      10, 0, 0, 255,
      20, 0, 0, 255,
      30, 0, 0, 255,
      40, 0, 0, 255,
      50, 0, 0, 255,
      60, 0, 0, 255,
    ]);
    const grid = createProjectiveGrid([
      { x: 1, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 1 },
      { x: 1, y: 1 },
    ]);

    expect([...warpImageData(source, grid, 2, 2).data]).toEqual([
      20, 0, 0, 255,
      30, 0, 0, 255,
      50, 0, 0, 255,
      60, 0, 0, 255,
    ]);
  });

  it("rejects an invalid/folded grid before allocating output", () => {
    const source = image(2, 2, new Array(16).fill(255));
    const grid = fullGrid(2, 2);
    grid[2][2] = { x: -10, y: 0.5 };

    expect(() => warpImageData(source, grid, 2, 2)).toThrow(/folds|reverses/);
  });

  it("reports row progress and cooperatively cancels", () => {
    const source = image(2, 2, new Array(16).fill(255));
    const progress = vi.fn();
    let checks = 0;

    expect(() =>
      warpImageData(source, fullGrid(2, 2), 5, 5, {
        onProgress: progress,
        shouldCancel: () => {
          checks += 1;
          return checks === 3;
        },
      }),
    ).toThrow(WarpCancelledError);
    expect(progress).toHaveBeenCalledTimes(2);
    expect(progress).toHaveBeenLastCalledWith(2, 5);
  });
});

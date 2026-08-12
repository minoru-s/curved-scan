import { describe, expect, it } from "vitest";
import { proposeDocumentCorners } from "./autoDetect";

function imageData(
  width: number,
  height: number,
  colour: readonly [number, number, number, number],
): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let offset = 0; offset < data.length; offset += 4) {
    data.set(colour, offset);
  }
  return { width, height, data, colorSpace: "srgb" } as ImageData;
}

function fillRectangle(
  image: ImageData,
  left: number,
  top: number,
  right: number,
  bottom: number,
  colour: readonly [number, number, number, number],
): void {
  for (let y = top; y <= bottom; y += 1) {
    for (let x = left; x <= right; x += 1) {
      image.data.set(colour, (y * image.width + x) * 4);
    }
  }
}

describe("proposeDocumentCorners", () => {
  it("uses the largest opaque region of a transparent PNG", () => {
    const image = imageData(24, 16, [0, 0, 0, 0]);
    fillRectangle(image, 4, 3, 19, 12, [244, 242, 235, 255]);
    // A disconnected opaque speck should not pull a corner away from the page.
    image.data.set([255, 255, 255, 255], 0);

    const result = proposeDocumentCorners(image);

    expect(result?.method).toBe("alpha");
    expect(result?.corners).toEqual([
      { x: 4, y: 3 },
      { x: 19, y: 3 },
      { x: 19, y: 12 },
      { x: 4, y: 12 },
    ]);
    expect(result?.confidence).toBeGreaterThan(0.5);
  });

  it("uses border contrast for an ordinary opaque photograph", () => {
    const image = imageData(30, 20, [35, 42, 48, 255]);
    fillRectangle(image, 5, 4, 24, 16, [238, 236, 228, 255]);
    // Simulated dark print on the paper creates holes but not a new component.
    fillRectangle(image, 10, 8, 18, 10, [40, 45, 50, 255]);

    const result = proposeDocumentCorners(image);

    expect(result?.method).toBe("contrast");
    expect(result?.corners).toEqual([
      { x: 5, y: 4 },
      { x: 24, y: 4 },
      { x: 24, y: 16 },
      { x: 5, y: 16 },
    ]);
  });

  it("keeps four distinct corners when the page is rotated 45 degrees", () => {
    const image = imageData(21, 21, [0, 0, 0, 0]);
    for (let y = 2; y <= 18; y += 1) {
      for (let x = 2; x <= 18; x += 1) {
        if (Math.abs(x - 10) + Math.abs(y - 10) <= 8) {
          image.data.set([245, 245, 240, 255], (y * image.width + x) * 4);
        }
      }
    }

    expect(proposeDocumentCorners(image)?.corners).toEqual([
      { x: 10, y: 2 },
      { x: 18, y: 10 },
      { x: 10, y: 18 },
      { x: 2, y: 10 },
    ]);
  });

  it("returns null for images without a separable page", () => {
    const opaqueFlatImage = imageData(20, 12, [200, 200, 200, 255]);
    const transparentImage = imageData(20, 12, [0, 0, 0, 0]);

    expect(proposeDocumentCorners(opaqueFlatImage)).toBeNull();
    expect(proposeDocumentCorners(transparentImage)).toBeNull();
  });

  it("downsamples large inputs while keeping the proposal near the source boundary", () => {
    const image = imageData(240, 160, [20, 25, 30, 255]);
    fillRectangle(image, 32, 24, 207, 135, [230, 230, 225, 255]);

    const result = proposeDocumentCorners(image, { maxSampleDimension: 48 });

    expect(result).not.toBeNull();
    expect(result?.corners[0].x).toBeGreaterThanOrEqual(30);
    expect(result?.corners[0].x).toBeLessThanOrEqual(36);
    expect(result?.corners[0].y).toBeGreaterThanOrEqual(22);
    expect(result?.corners[0].y).toBeLessThanOrEqual(28);
    expect(result?.corners[2].x).toBeGreaterThanOrEqual(204);
    expect(result?.corners[2].x).toBeLessThanOrEqual(210);
    expect(result?.corners[2].y).toBeGreaterThanOrEqual(132);
    expect(result?.corners[2].y).toBeLessThanOrEqual(138);
  });

  it("validates ImageData and option ranges", () => {
    const malformed = {
      width: 10,
      height: 10,
      data: new Uint8ClampedArray(12),
      colorSpace: "srgb",
    } as ImageData;
    expect(() => proposeDocumentCorners(malformed)).toThrow(/enough RGBA/u);
    expect(() =>
      proposeDocumentCorners(imageData(10, 10, [0, 0, 0, 0]), {
        alphaBackgroundThreshold: 200,
        alphaForegroundThreshold: 100,
      }),
    ).toThrow(/greater than/u);
  });
});

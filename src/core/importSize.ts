export const MAX_PROCESSING_PIXELS = 24_000_000;

export type ImportSize = {
  width: number;
  height: number;
  downscaled: boolean;
  scale: number;
};

/** Fits an imported image inside a pixel budget without changing its aspect ratio. */
export function fitImportSize(
  width: number,
  height: number,
  maxPixels = MAX_PROCESSING_PIXELS,
): ImportSize {
  if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
    throw new RangeError("Image dimensions must be positive integers.");
  }
  if (!Number.isInteger(maxPixels) || maxPixels < 1) {
    throw new RangeError("The processing pixel limit must be a positive integer.");
  }

  const pixelCount = width * height;
  if (pixelCount <= maxPixels) {
    return { width, height, downscaled: false, scale: 1 };
  }

  const scale = Math.sqrt(maxPixels / pixelCount);
  const fittedWidth = Math.max(1, Math.floor(width * scale));
  const fittedHeight = Math.max(1, Math.floor(height * scale));
  return {
    width: fittedWidth,
    height: fittedHeight,
    downscaled: true,
    scale: Math.min(fittedWidth / width, fittedHeight / height),
  };
}

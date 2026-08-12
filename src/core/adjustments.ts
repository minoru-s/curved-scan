export type ScanMode = "photo" | "document" | "book";

export type ImageAdjustments = {
  brightness: number;
  contrast: number;
  saturation: number;
  grayscale: boolean;
};

export const MODE_ADJUSTMENTS: Record<ScanMode, ImageAdjustments> = {
  photo: { brightness: 0, contrast: 0, saturation: 0, grayscale: false },
  document: { brightness: 3, contrast: 14, saturation: -8, grayscale: false },
  book: { brightness: 2, contrast: 8, saturation: -4, grayscale: false },
};

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

/** Applies non-generative global tone adjustments to RGBA pixels in place. */
export function applyImageAdjustments(
  pixels: Uint8ClampedArray,
  settings: ImageAdjustments,
): Uint8ClampedArray {
  const brightnessOffset = (settings.brightness / 100) * 255;
  const contrastFactor = (259 * (settings.contrast + 255)) / (255 * (259 - settings.contrast));
  const saturationFactor = 1 + settings.saturation / 100;

  for (let offset = 0; offset < pixels.length; offset += 4) {
    let red = contrastFactor * (pixels[offset] - 128) + 128 + brightnessOffset;
    let green = contrastFactor * (pixels[offset + 1] - 128) + 128 + brightnessOffset;
    let blue = contrastFactor * (pixels[offset + 2] - 128) + 128 + brightnessOffset;
    const luminance = red * 0.2126 + green * 0.7152 + blue * 0.0722;

    if (settings.grayscale) {
      red = luminance;
      green = luminance;
      blue = luminance;
    } else {
      red = luminance + (red - luminance) * saturationFactor;
      green = luminance + (green - luminance) * saturationFactor;
      blue = luminance + (blue - luminance) * saturationFactor;
    }

    pixels[offset] = clampByte(red);
    pixels[offset + 1] = clampByte(green);
    pixels[offset + 2] = clampByte(blue);
  }
  return pixels;
}

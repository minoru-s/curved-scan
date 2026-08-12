import {
  createOutputToSourceSampler,
  validateGrid,
  type Grid,
  type Point,
} from "./geometry";

export type ImageDataLike = {
  width: number;
  height: number;
  data: Uint8ClampedArray;
};

export type WarpOptions = {
  /**
   * Output-space region, useful for bounded-memory tiled export. Defaults to
   * the full output. The grid is still evaluated in full-output coordinates.
   */
  tile?: { x: number; y: number; width: number; height: number };
  /** Called after each completed tile row. */
  onProgress?: (completedRows: number, totalRows: number) => void;
  /** Cooperative cancellation check, evaluated before every output row. */
  shouldCancel?: () => boolean;
  /** RGBA used if round-off sends a sample beyond the decoded source. */
  background?: readonly [number, number, number, number];
  /** Skip validation only after the caller has validated this exact grid. */
  validate?: boolean;
};

export class WarpCancelledError extends Error {
  constructor() {
    super("Image warp was cancelled.");
    this.name = "WarpCancelledError";
  }
}

function assertPositiveInteger(value: number, label: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive integer.`);
  }
}

function assertSource(source: ImageDataLike): void {
  assertPositiveInteger(source.width, "Source width");
  assertPositiveInteger(source.height, "Source height");
  if (!(source.data instanceof Uint8ClampedArray)) {
    throw new TypeError("Source data must be a Uint8ClampedArray.");
  }
  if (source.data.length !== source.width * source.height * 4) {
    throw new RangeError("Source RGBA data length does not match its dimensions.");
  }
}

function writeBackground(
  target: Uint8ClampedArray,
  offset: number,
  background: readonly [number, number, number, number],
): void {
  target[offset] = background[0];
  target[offset + 1] = background[1];
  target[offset + 2] = background[2];
  target[offset + 3] = background[3];
}

function sampleBilinear(
  source: ImageDataLike,
  x: number,
  y: number,
  target: Uint8ClampedArray,
  targetOffset: number,
  background: readonly [number, number, number, number],
): void {
  // A half-pixel allowance retains the complete edge when normalized output
  // pixel centers land exactly on a user-selected source boundary.
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x < -0.5 ||
    y < -0.5 ||
    x > source.width - 0.5 ||
    y > source.height - 0.5
  ) {
    writeBackground(target, targetOffset, background);
    return;
  }

  const clampedX = Math.min(source.width - 1, Math.max(0, x));
  const clampedY = Math.min(source.height - 1, Math.max(0, y));
  const x0 = Math.floor(clampedX);
  const y0 = Math.floor(clampedY);
  const x1 = Math.min(source.width - 1, x0 + 1);
  const y1 = Math.min(source.height - 1, y0 + 1);
  const fx = clampedX - x0;
  const fy = clampedY - y0;
  const weight00 = (1 - fx) * (1 - fy);
  const weight10 = fx * (1 - fy);
  const weight01 = (1 - fx) * fy;
  const weight11 = fx * fy;
  const sourceOffset00 = (y0 * source.width + x0) * 4;
  const sourceOffset10 = (y0 * source.width + x1) * 4;
  const sourceOffset01 = (y1 * source.width + x0) * 4;
  const sourceOffset11 = (y1 * source.width + x1) * 4;

  // Interpolate premultiplied color, then unpremultiply. This avoids dark
  // fringes when a transparent PNG touches an opaque pixel.
  const alpha00 = source.data[sourceOffset00 + 3] / 255;
  const alpha10 = source.data[sourceOffset10 + 3] / 255;
  const alpha01 = source.data[sourceOffset01 + 3] / 255;
  const alpha11 = source.data[sourceOffset11 + 3] / 255;
  const weightedAlpha00 = weight00 * alpha00;
  const weightedAlpha10 = weight10 * alpha10;
  const weightedAlpha01 = weight01 * alpha01;
  const weightedAlpha11 = weight11 * alpha11;
  const alpha = weightedAlpha00 + weightedAlpha10 + weightedAlpha01 + weightedAlpha11;

  if (alpha <= 0) {
    target[targetOffset] = 0;
    target[targetOffset + 1] = 0;
    target[targetOffset + 2] = 0;
    target[targetOffset + 3] = 0;
    return;
  }

  for (let channel = 0; channel < 3; channel += 1) {
    target[targetOffset + channel] =
      (source.data[sourceOffset00 + channel] * weightedAlpha00 +
        source.data[sourceOffset10 + channel] * weightedAlpha10 +
        source.data[sourceOffset01 + channel] * weightedAlpha01 +
        source.data[sourceOffset11 + channel] * weightedAlpha11) /
      alpha;
  }
  target[targetOffset + 3] = alpha * 255;
}

/**
 * CPU reference renderer for the inverse page map. It is intentionally pure
 * and deterministic so the UI/WebGL path can be compared against it. For a
 * 24 MP export, call this on bounded tiles rather than allocating the entire
 * output and process it in a worker.
 */
export function warpImageData(
  source: ImageDataLike,
  grid: Grid,
  outputWidth: number,
  outputHeight: number,
  options: WarpOptions = {},
): ImageDataLike {
  assertSource(source);
  assertPositiveInteger(outputWidth, "Output width");
  assertPositiveInteger(outputHeight, "Output height");

  if (options.validate !== false) {
    const validation = validateGrid(grid);
    if (!validation.valid) {
      throw new RangeError(validation.issues[0]?.message ?? "The warp grid is invalid.");
    }
  }

  const tile = options.tile ?? { x: 0, y: 0, width: outputWidth, height: outputHeight };
  for (const [value, label] of [
    [tile.x, "Tile x"],
    [tile.y, "Tile y"],
    [tile.width, "Tile width"],
    [tile.height, "Tile height"],
  ] as const) {
    if (!Number.isInteger(value) || value < 0 || (label.includes("width") || label.includes("height")) && value < 1) {
      throw new RangeError(`${label} must be ${label.includes("width") || label.includes("height") ? "positive" : "non-negative"}.`);
    }
  }
  if (tile.x + tile.width > outputWidth || tile.y + tile.height > outputHeight) {
    throw new RangeError("The output tile must fit inside the full output dimensions.");
  }

  const background = options.background ?? ([255, 255, 255, 255] as const);
  if (
    background.length !== 4 ||
    background.some((channel) => !Number.isFinite(channel) || channel < 0 || channel > 255)
  ) {
    throw new RangeError("Background must contain four channels in the range 0 to 255.");
  }

  const target = new Uint8ClampedArray(tile.width * tile.height * 4);
  const map = createOutputToSourceSampler(grid);
  const sourcePoint: Point = { x: 0, y: 0 };

  for (let tileY = 0; tileY < tile.height; tileY += 1) {
    if (options.shouldCancel?.()) throw new WarpCancelledError();
    const outputY = tile.y + tileY;
    // Endpoints coincide with user-selected page bounds; the one-pixel output
    // case uses the center to avoid division by zero.
    const v = outputHeight === 1 ? 0.5 : outputY / (outputHeight - 1);

    for (let tileX = 0; tileX < tile.width; tileX += 1) {
      const outputX = tile.x + tileX;
      const u = outputWidth === 1 ? 0.5 : outputX / (outputWidth - 1);
      map(u, v, sourcePoint);
      sampleBilinear(
        source,
        sourcePoint.x,
        sourcePoint.y,
        target,
        (tileY * tile.width + tileX) * 4,
        background,
      );
    }

    options.onProgress?.(tileY + 1, tile.height);
  }

  return { width: tile.width, height: tile.height, data: target };
}

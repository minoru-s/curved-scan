import type { Corners, Point } from "./geometry";

/** A point in source-image pixel coordinates. */
export type DetectedPoint = Point;

/** Corners ordered clockwise: top-left, top-right, bottom-right, bottom-left. */
export type DetectedCorners = Corners;

export interface AutoDetectOptions {
  /** Longest side used by the working mask. Larger values trade memory for precision. */
  maxSampleDimension?: number;
  /** Alpha at or below this value is considered transparent background. */
  alphaBackgroundThreshold?: number;
  /** Alpha at or above this value is considered foreground in alpha mode. */
  alphaForegroundThreshold?: number;
  /** Minimum RMS RGB distance from the estimated border colour. */
  contrastThreshold?: number;
  /** Smallest accepted connected component as a fraction of the sampled image. */
  minComponentRatio?: number;
}

export interface AutoDetectResult {
  corners: DetectedCorners;
  /** Heuristic 0..1 score. It is only suitable for deciding whether to show a warning. */
  confidence: number;
  /** Signal used to construct the foreground mask. */
  method: "alpha" | "contrast";
}

interface ResolvedOptions {
  maxSampleDimension: number;
  alphaBackgroundThreshold: number;
  alphaForegroundThreshold: number;
  contrastThreshold: number;
  minComponentRatio: number;
}

interface BackgroundColour {
  red: number;
  green: number;
  blue: number;
}

interface Component {
  size: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  supportPoints: DetectedPoint[];
  supportScores: number[];
}

const SUPPORT_DIRECTIONS = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
] as const;

const DEFAULT_OPTIONS: ResolvedOptions = {
  maxSampleDimension: 640,
  alphaBackgroundThreshold: 16,
  alphaForegroundThreshold: 128,
  contrastThreshold: 32,
  minComponentRatio: 0.004,
};

function finiteInRange(
  value: number | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new RangeError(`${name} must be between ${minimum} and ${maximum}.`);
  }
  return value;
}

function resolveOptions(options: AutoDetectOptions): ResolvedOptions {
  const alphaBackgroundThreshold = finiteInRange(
    options.alphaBackgroundThreshold,
    DEFAULT_OPTIONS.alphaBackgroundThreshold,
    0,
    255,
    "alphaBackgroundThreshold",
  );
  const alphaForegroundThreshold = finiteInRange(
    options.alphaForegroundThreshold,
    DEFAULT_OPTIONS.alphaForegroundThreshold,
    0,
    255,
    "alphaForegroundThreshold",
  );
  if (alphaForegroundThreshold <= alphaBackgroundThreshold) {
    throw new RangeError(
      "alphaForegroundThreshold must be greater than alphaBackgroundThreshold.",
    );
  }

  return {
    maxSampleDimension: Math.round(
      finiteInRange(
        options.maxSampleDimension,
        DEFAULT_OPTIONS.maxSampleDimension,
        32,
        4096,
        "maxSampleDimension",
      ),
    ),
    alphaBackgroundThreshold,
    alphaForegroundThreshold,
    contrastThreshold: finiteInRange(
      options.contrastThreshold,
      DEFAULT_OPTIONS.contrastThreshold,
      1,
      255,
      "contrastThreshold",
    ),
    minComponentRatio: finiteInRange(
      options.minComponentRatio,
      DEFAULT_OPTIONS.minComponentRatio,
      0.000_001,
      0.5,
      "minComponentRatio",
    ),
  };
}

function validateImageData(image: ImageData): void {
  if (
    !Number.isInteger(image.width) ||
    !Number.isInteger(image.height) ||
    image.width <= 0 ||
    image.height <= 0
  ) {
    throw new RangeError("ImageData must have positive integer dimensions.");
  }
  const expectedLength = image.width * image.height * 4;
  if (image.data.length < expectedLength) {
    throw new RangeError("ImageData does not contain enough RGBA pixels.");
  }
}

function pixelOffset(image: ImageData, x: number, y: number): number {
  return (y * image.width + x) * 4;
}

function quantizedColourKey(data: Uint8ClampedArray, offset: number): number {
  return ((data[offset] >> 4) << 8) | ((data[offset + 1] >> 4) << 4) | (data[offset + 2] >> 4);
}

/**
 * Finds the most frequent coarse RGB colour on the image border, then averages
 * the samples in that bin. A mode is less affected than a mean when the paper
 * itself touches one edge of the photograph.
 */
function estimateBackground(image: ImageData, stride: number): BackgroundColour {
  const counts = new Uint32Array(4096);
  const redSums = new Float64Array(4096);
  const greenSums = new Float64Array(4096);
  const blueSums = new Float64Array(4096);

  const add = (x: number, y: number): void => {
    const offset = pixelOffset(image, x, y);
    if (image.data[offset + 3] === 0) return;
    const key = quantizedColourKey(image.data, offset);
    counts[key] += 1;
    redSums[key] += image.data[offset];
    greenSums[key] += image.data[offset + 1];
    blueSums[key] += image.data[offset + 2];
  };

  for (let x = 0; x < image.width; x += stride) {
    add(x, 0);
    if (image.height > 1) add(x, image.height - 1);
  }
  for (let y = stride; y < image.height - 1; y += stride) {
    add(0, y);
    if (image.width > 1) add(image.width - 1, y);
  }

  let bestKey = 0;
  for (let key = 1; key < counts.length; key += 1) {
    if (counts[key] > counts[bestKey]) bestKey = key;
  }
  const count = counts[bestKey];
  if (count === 0) return { red: 0, green: 0, blue: 0 };
  return {
    red: redSums[bestKey] / count,
    green: greenSums[bestKey] / count,
    blue: blueSums[bestKey] / count,
  };
}

function updateExtremes(component: Component, point: DetectedPoint): void {
  component.minX = Math.min(component.minX, point.x);
  component.minY = Math.min(component.minY, point.y);
  component.maxX = Math.max(component.maxX, point.x);
  component.maxY = Math.max(component.maxY, point.y);

  for (let index = 0; index < SUPPORT_DIRECTIONS.length; index += 1) {
    const [directionX, directionY] = SUPPORT_DIRECTIONS[index];
    const score = point.x * directionX + point.y * directionY;
    const current = component.supportPoints[index];
    if (
      score > component.supportScores[index] ||
      (score === component.supportScores[index] &&
        (point.y < current.y || (point.y === current.y && point.x < current.x)))
    ) {
      component.supportScores[index] = score;
      component.supportPoints[index] = point;
    }
  }
}

function largestComponent(
  mask: Uint8Array,
  sampleWidth: number,
  sampleHeight: number,
  xCoordinates: Int32Array,
  yCoordinates: Int32Array,
): Component | null {
  const visited = new Uint8Array(mask.length);
  const queue = new Int32Array(mask.length);
  let largest: Component | null = null;

  for (let start = 0; start < mask.length; start += 1) {
    if (mask[start] === 0 || visited[start] !== 0) continue;

    let queueStart = 0;
    let queueEnd = 1;
    queue[0] = start;
    visited[start] = 1;
    const startSampleX = start % sampleWidth;
    const startSampleY = Math.floor(start / sampleWidth);
    const firstPoint = {
      x: xCoordinates[startSampleX],
      y: yCoordinates[startSampleY],
    };
    const component: Component = {
      size: 0,
      minX: firstPoint.x,
      minY: firstPoint.y,
      maxX: firstPoint.x,
      maxY: firstPoint.y,
      supportPoints: SUPPORT_DIRECTIONS.map(() => firstPoint),
      supportScores: SUPPORT_DIRECTIONS.map(
        ([directionX, directionY]) =>
          firstPoint.x * directionX + firstPoint.y * directionY,
      ),
    };

    while (queueStart < queueEnd) {
      const index = queue[queueStart];
      queueStart += 1;
      const sampleX = index % sampleWidth;
      const sampleY = Math.floor(index / sampleWidth);
      component.size += 1;
      updateExtremes(component, {
        x: xCoordinates[sampleX],
        y: yCoordinates[sampleY],
      });

      const minNeighbourX = Math.max(0, sampleX - 1);
      const maxNeighbourX = Math.min(sampleWidth - 1, sampleX + 1);
      const minNeighbourY = Math.max(0, sampleY - 1);
      const maxNeighbourY = Math.min(sampleHeight - 1, sampleY + 1);
      for (let neighbourY = minNeighbourY; neighbourY <= maxNeighbourY; neighbourY += 1) {
        for (let neighbourX = minNeighbourX; neighbourX <= maxNeighbourX; neighbourX += 1) {
          const neighbour = neighbourY * sampleWidth + neighbourX;
          if (mask[neighbour] === 0 || visited[neighbour] !== 0) continue;
          visited[neighbour] = 1;
          queue[queueEnd] = neighbour;
          queueEnd += 1;
        }
      }
    }

    if (largest === null || component.size > largest.size) largest = component;
  }

  return largest;
}

function polygonArea(corners: DetectedCorners): number {
  let twiceArea = 0;
  for (let index = 0; index < corners.length; index += 1) {
    const current = corners[index];
    const next = corners[(index + 1) % corners.length];
    twiceArea += current.x * next.y - next.x * current.y;
  }
  return Math.abs(twiceArea) / 2;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function cornersFromSupportPoints(component: Component): DetectedCorners | null {
  const unique = new Map<string, DetectedPoint>();
  for (const point of component.supportPoints) {
    unique.set(`${point.x},${point.y}`, point);
  }
  const candidates = [...unique.values()];
  if (candidates.length < 4) return null;

  const centre = candidates.reduce(
    (sum, point) => ({ x: sum.x + point.x, y: sum.y + point.y }),
    { x: 0, y: 0 },
  );
  centre.x /= candidates.length;
  centre.y /= candidates.length;
  // With screen coordinates (positive y points down), ascending atan2 order is clockwise.
  candidates.sort(
    (left, right) =>
      Math.atan2(left.y - centre.y, left.x - centre.x) -
      Math.atan2(right.y - centre.y, right.x - centre.x),
  );

  let best: DetectedCorners | null = null;
  let bestArea = -1;
  for (let first = 0; first < candidates.length - 3; first += 1) {
    for (let second = first + 1; second < candidates.length - 2; second += 1) {
      for (let third = second + 1; third < candidates.length - 1; third += 1) {
        for (let fourth = third + 1; fourth < candidates.length; fourth += 1) {
          const corners: DetectedCorners = [
            candidates[first],
            candidates[second],
            candidates[third],
            candidates[fourth],
          ];
          const area = polygonArea(corners);
          if (area > bestArea) {
            best = corners;
            bestArea = area;
          }
        }
      }
    }
  }
  if (best === null) return null;

  let start = 0;
  for (let index = 1; index < best.length; index += 1) {
    const score = best[index].x + best[index].y;
    const startScore = best[start].x + best[start].y;
    if (
      score < startScore ||
      (score === startScore &&
        (best[index].y < best[start].y ||
          (best[index].y === best[start].y && best[index].x < best[start].x)))
    ) {
      start = index;
    }
  }
  return [
    best[start],
    best[(start + 1) % 4],
    best[(start + 2) % 4],
    best[(start + 3) % 4],
  ];
}

/**
 * Proposes a paper quadrilateral without network access or model dependencies.
 *
 * Transparent PNGs use their alpha silhouette. Ordinary opaque images use the
 * dominant border colour as a background estimate. The largest connected
 * foreground region is selected, so isolated high-contrast clutter is ignored.
 * `null` means that no defensible proposal was found; callers should retain the
 * default inset rectangle and let the user place its handles manually.
 */
export function proposeDocumentCorners(
  image: ImageData,
  options: AutoDetectOptions = {},
): AutoDetectResult | null {
  validateImageData(image);
  const resolved = resolveOptions(options);
  if (image.width < 3 || image.height < 3) return null;

  const stride = Math.max(
    1,
    Math.ceil(Math.max(image.width, image.height) / resolved.maxSampleDimension),
  );
  const sampleWidth = Math.ceil(image.width / stride);
  const sampleHeight = Math.ceil(image.height / stride);
  const xCoordinates = new Int32Array(sampleWidth);
  const yCoordinates = new Int32Array(sampleHeight);
  for (let x = 0; x < sampleWidth; x += 1) {
    xCoordinates[x] = Math.min(image.width - 1, x * stride + Math.floor(stride / 2));
  }
  for (let y = 0; y < sampleHeight; y += 1) {
    yCoordinates[y] = Math.min(image.height - 1, y * stride + Math.floor(stride / 2));
  }

  let transparentSamples = 0;
  let opaqueSamples = 0;
  for (let sampleY = 0; sampleY < sampleHeight; sampleY += 1) {
    for (let sampleX = 0; sampleX < sampleWidth; sampleX += 1) {
      const offset = pixelOffset(image, xCoordinates[sampleX], yCoordinates[sampleY]);
      const alpha = image.data[offset + 3];
      if (alpha <= resolved.alphaBackgroundThreshold) transparentSamples += 1;
      if (alpha >= resolved.alphaForegroundThreshold) opaqueSamples += 1;
    }
  }

  const sampleCount = sampleWidth * sampleHeight;
  const useAlpha =
    transparentSamples >= Math.max(4, Math.ceil(sampleCount * 0.01)) &&
    opaqueSamples >= Math.max(4, Math.ceil(sampleCount * resolved.minComponentRatio));
  const background = useAlpha ? null : estimateBackground(image, stride);
  const contrastThresholdSquared = resolved.contrastThreshold ** 2 * 3;
  const mask = new Uint8Array(sampleCount);

  for (let sampleY = 0; sampleY < sampleHeight; sampleY += 1) {
    for (let sampleX = 0; sampleX < sampleWidth; sampleX += 1) {
      const sampleIndex = sampleY * sampleWidth + sampleX;
      const offset = pixelOffset(image, xCoordinates[sampleX], yCoordinates[sampleY]);
      const alpha = image.data[offset + 3];
      if (useAlpha) {
        mask[sampleIndex] = alpha >= resolved.alphaForegroundThreshold ? 1 : 0;
        continue;
      }
      if (alpha <= resolved.alphaBackgroundThreshold || background === null) continue;
      const redDifference = image.data[offset] - background.red;
      const greenDifference = image.data[offset + 1] - background.green;
      const blueDifference = image.data[offset + 2] - background.blue;
      const distanceSquared =
        redDifference ** 2 + greenDifference ** 2 + blueDifference ** 2;
      mask[sampleIndex] = distanceSquared >= contrastThresholdSquared ? 1 : 0;
    }
  }

  const component = largestComponent(
    mask,
    sampleWidth,
    sampleHeight,
    xCoordinates,
    yCoordinates,
  );
  if (component === null || component.size < sampleCount * resolved.minComponentRatio) {
    return null;
  }

  const corners = cornersFromSupportPoints(component);
  if (corners === null) return null;
  const area = polygonArea(corners);
  const imageArea = image.width * image.height;
  if (area < imageArea * resolved.minComponentRatio) return null;
  const boundingArea =
    (component.maxX - component.minX + 1) * (component.maxY - component.minY + 1);
  if (boundingArea <= 0) return null;

  const sampledCoverage = component.size / sampleCount;
  const componentSolidity = component.size / Math.max(1, boundingArea / (stride * stride));
  const geometricCoverage = area / imageArea;
  const confidence = clamp01(
    (useAlpha ? 0.28 : 0.18) +
      Math.min(0.32, geometricCoverage * 0.8) +
      Math.min(0.25, componentSolidity * 0.25) +
      Math.min(0.15, sampledCoverage * 0.3),
  );

  return {
    corners,
    confidence,
    method: useAlpha ? "alpha" : "contrast",
  };
}

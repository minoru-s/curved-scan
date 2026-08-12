/** A point in decoded source-image pixel coordinates. */
export type Point = { x: number; y: number };

/**
 * Output-to-input control points, stored row-major as grid[v][u].
 * A 5 x 5 grid says where each evenly spaced point on the flat output page
 * can be found in the photographed source image.
 */
export type Grid = Point[][];

/** Corner order is top-left, top-right, bottom-right, bottom-left. */
export type Corners = readonly [Point, Point, Point, Point];

export type Homography = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export type GridIssueCode =
  | "shape"
  | "non-finite"
  | "invalid-corners"
  | "folded"
  | "extreme-compression";

export type GridIssue = {
  code: GridIssueCode;
  message: string;
  row?: number;
  column?: number;
};

export type GridValidation = {
  valid: boolean;
  issues: GridIssue[];
  /** Smallest sampled absolute Jacobian divided by the median sample. */
  minJacobianRatio: number;
};

export type ValidateGridOptions = {
  /** Samples along each axis inside every grid cell. Must be at least 2. */
  samplesPerCell?: number;
  /** Reject a locally compressed map below this relative Jacobian. */
  minJacobianRatio?: number;
};

export type OutputSize = { width: number; height: number };

export type OutputToSourceSampler = (u: number, v: number, target?: Point) => Point;

const NUMERIC_EPSILON = 1e-10;
const DEFAULT_MIN_JACOBIAN_RATIO = 1e-4;

export function distance(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function isFinitePoint(point: Point | undefined): point is Point {
  return point !== undefined && Number.isFinite(point.x) && Number.isFinite(point.y);
}

function cross(a: Point, b: Point, c: Point): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function polygonArea(points: readonly Point[]): number {
  let twiceArea = 0;
  for (let index = 0; index < points.length; index += 1) {
    const next = (index + 1) % points.length;
    twiceArea += points[index].x * points[next].y - points[next].x * points[index].y;
  }
  return twiceArea / 2;
}

function pointScale(points: readonly Point[]): number {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const point of points) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }

  return Math.max(1, maxX - minX, maxY - minY);
}

function assertUsableCorners(corners: readonly Point[]): asserts corners is Corners {
  if (corners.length !== 4 || !corners.every(isFinitePoint)) {
    throw new TypeError("Corners must contain four finite points.");
  }

  const scaleSquared = pointScale(corners) ** 2;
  const epsilon = scaleSquared * NUMERIC_EPSILON;
  const area = polygonArea(corners);

  // Source images use a downward-pointing y axis. TL -> TR -> BR -> BL is
  // therefore positive (clockwise in Cartesian coordinates).
  if (!(area > epsilon)) {
    throw new RangeError(
      "Corners must be ordered top-left, top-right, bottom-right, bottom-left without crossing.",
    );
  }

  for (let index = 0; index < 4; index += 1) {
    const previous = corners[(index + 3) % 4];
    const current = corners[index];
    const next = corners[(index + 1) % 4];
    if (!(cross(previous, current, next) > epsilon)) {
      throw new RangeError("The four corners must form a strictly convex quadrilateral.");
    }
  }
}

/**
 * Construct the exact projective transform from the unit output square to a
 * source-image quadrilateral.
 */
export function createUnitSquareHomography(corners: readonly Point[]): Homography {
  assertUsableCorners(corners);
  const [p00, p10, p11, p01] = corners;

  const sx = p00.x - p10.x + p11.x - p01.x;
  const sy = p00.y - p10.y + p11.y - p01.y;
  const scale = pointScale(corners);
  const affineEpsilon = scale * NUMERIC_EPSILON;

  let g = 0;
  let h = 0;

  if (Math.abs(sx) > affineEpsilon || Math.abs(sy) > affineEpsilon) {
    const dx1 = p10.x - p11.x;
    const dx2 = p01.x - p11.x;
    const dy1 = p10.y - p11.y;
    const dy2 = p01.y - p11.y;
    const denominator = dx1 * dy2 - dx2 * dy1;

    if (Math.abs(denominator) <= scale * scale * NUMERIC_EPSILON) {
      throw new RangeError("The corner quadrilateral does not define a stable projective transform.");
    }

    g = (sx * dy2 - dx2 * sy) / denominator;
    h = (dx1 * sy - sx * dy1) / denominator;
  }

  const a = p10.x * (g + 1) - p00.x;
  const b = p01.x * (h + 1) - p00.x;
  const c = p00.x;
  const d = p10.y * (g + 1) - p00.y;
  const e = p01.y * (h + 1) - p00.y;
  const f = p00.y;

  return [a, b, c, d, e, f, g, h, 1];
}

export function transformPoint(homography: Homography, u: number, v: number): Point {
  const [a, b, c, d, e, f, g, h, i] = homography;
  const denominator = g * u + h * v + i;
  if (Math.abs(denominator) <= NUMERIC_EPSILON) {
    throw new RangeError("The projective transform reaches infinity inside the output page.");
  }

  return {
    x: (a * u + b * v + c) / denominator,
    y: (d * u + e * v + f) / denominator,
  };
}

/** Create an evenly parameterized output-to-input grid with exact perspective. */
export function createProjectiveGrid(corners: readonly Point[], size = 5): Grid {
  if (!Number.isInteger(size) || size < 2) {
    throw new RangeError("Grid size must be an integer of at least 2.");
  }

  const homography = createUnitSquareHomography(corners);
  return Array.from({ length: size }, (_, row) => {
    const v = row / (size - 1);
    return Array.from({ length: size }, (_unused, column) => {
      const u = column / (size - 1);
      return transformPoint(homography, u, v);
    });
  });
}

type GridShape = { rows: number; columns: number };

function inspectGridShape(grid: Grid): GridShape | null {
  if (!Array.isArray(grid) || grid.length < 2 || !Array.isArray(grid[0]) || grid[0].length < 2) {
    return null;
  }

  const columns = grid[0].length;
  if (grid.some((row) => !Array.isArray(row) || row.length !== columns)) {
    return null;
  }

  return { rows: grid.length, columns };
}

export function getGridCorners(grid: Grid): Corners {
  const shape = inspectGridShape(grid);
  if (shape === null) {
    throw new TypeError("Grid must be a rectangular array of at least 2 x 2 points.");
  }

  const { rows, columns } = shape;
  return [grid[0][0], grid[0][columns - 1], grid[rows - 1][columns - 1], grid[rows - 1][0]];
}

type PreparedGrid = {
  rows: number;
  columns: number;
  homography: Homography;
  residuals: Float64Array;
};

function prepareGrid(grid: Grid): PreparedGrid {
  const shape = inspectGridShape(grid);
  if (shape === null) {
    throw new TypeError("Grid must be a rectangular array of at least 2 x 2 points.");
  }
  if (!grid.every((row) => row.every(isFinitePoint))) {
    throw new TypeError("Every grid point must have finite x and y coordinates.");
  }

  const homography = createUnitSquareHomography(getGridCorners(grid));
  const residuals = new Float64Array(shape.rows * shape.columns * 2);

  for (let row = 0; row < shape.rows; row += 1) {
    const v = row / (shape.rows - 1);
    for (let column = 0; column < shape.columns; column += 1) {
      const u = column / (shape.columns - 1);
      const base = transformPoint(homography, u, v);
      const offset = (row * shape.columns + column) * 2;
      residuals[offset] = grid[row][column].x - base.x;
      residuals[offset + 1] = grid[row][column].y - base.y;
    }
  }

  return { ...shape, homography, residuals };
}

type PointAndDerivatives = {
  x: number;
  y: number;
  dxDu: number;
  dyDu: number;
  dxDv: number;
  dyDv: number;
};

function evaluatePreparedGrid(prepared: PreparedGrid, u: number, v: number): PointAndDerivatives {
  const clampedU = Math.min(1, Math.max(0, u));
  const clampedV = Math.min(1, Math.max(0, v));
  const columnPosition = clampedU * (prepared.columns - 1);
  const rowPosition = clampedV * (prepared.rows - 1);
  const column = Math.min(Math.floor(columnPosition), prepared.columns - 2);
  const row = Math.min(Math.floor(rowPosition), prepared.rows - 2);
  const localU = columnPosition - column;
  const localV = rowPosition - row;

  const index00 = (row * prepared.columns + column) * 2;
  const index10 = index00 + 2;
  const index01 = index00 + prepared.columns * 2;
  const index11 = index01 + 2;
  const residuals = prepared.residuals;

  const r00x = residuals[index00];
  const r00y = residuals[index00 + 1];
  const r10x = residuals[index10];
  const r10y = residuals[index10 + 1];
  const r01x = residuals[index01];
  const r01y = residuals[index01 + 1];
  const r11x = residuals[index11];
  const r11y = residuals[index11 + 1];

  const residualX =
    r00x +
    localU * (r10x - r00x) +
    localV * (r01x - r00x) +
    localU * localV * (r00x - r10x - r01x + r11x);
  const residualY =
    r00y +
    localU * (r10y - r00y) +
    localV * (r01y - r00y) +
    localU * localV * (r00y - r10y - r01y + r11y);

  const residualDxDu =
    (prepared.columns - 1) *
    ((1 - localV) * (r10x - r00x) + localV * (r11x - r01x));
  const residualDyDu =
    (prepared.columns - 1) *
    ((1 - localV) * (r10y - r00y) + localV * (r11y - r01y));
  const residualDxDv =
    (prepared.rows - 1) *
    ((1 - localU) * (r01x - r00x) + localU * (r11x - r10x));
  const residualDyDv =
    (prepared.rows - 1) *
    ((1 - localU) * (r01y - r00y) + localU * (r11y - r10y));

  const [a, b, c, d, e, f, g, h, i] = prepared.homography;
  const denominator = g * clampedU + h * clampedV + i;
  const numeratorX = a * clampedU + b * clampedV + c;
  const numeratorY = d * clampedU + e * clampedV + f;
  const denominatorSquared = denominator * denominator;

  return {
    x: numeratorX / denominator + residualX,
    y: numeratorY / denominator + residualY,
    dxDu: (a * denominator - numeratorX * g) / denominatorSquared + residualDxDu,
    dyDu: (d * denominator - numeratorY * g) / denominatorSquared + residualDyDu,
    dxDv: (b * denominator - numeratorX * h) / denominatorSquared + residualDxDv,
    dyDv: (e * denominator - numeratorY * h) / denominatorSquared + residualDyDv,
  };
}

/** Build a reusable mapper; pass target to avoid per-pixel allocations. */
export function createOutputToSourceSampler(grid: Grid): OutputToSourceSampler {
  const prepared = prepareGrid(grid);

  return (u: number, v: number, target: Point = { x: 0, y: 0 }): Point => {
    if (!Number.isFinite(u) || !Number.isFinite(v)) {
      throw new TypeError("Normalized output coordinates must be finite.");
    }

    const clampedU = Math.min(1, Math.max(0, u));
    const clampedV = Math.min(1, Math.max(0, v));
    const columnPosition = clampedU * (prepared.columns - 1);
    const rowPosition = clampedV * (prepared.rows - 1);
    const column = Math.min(Math.floor(columnPosition), prepared.columns - 2);
    const row = Math.min(Math.floor(rowPosition), prepared.rows - 2);
    const localU = columnPosition - column;
    const localV = rowPosition - row;

    const index00 = (row * prepared.columns + column) * 2;
    const index10 = index00 + 2;
    const index01 = index00 + prepared.columns * 2;
    const index11 = index01 + 2;
    const residuals = prepared.residuals;

    const r00x = residuals[index00];
    const r00y = residuals[index00 + 1];
    const residualX =
      r00x +
      localU * (residuals[index10] - r00x) +
      localV * (residuals[index01] - r00x) +
      localU *
        localV *
        (r00x - residuals[index10] - residuals[index01] + residuals[index11]);
    const residualY =
      r00y +
      localU * (residuals[index10 + 1] - r00y) +
      localV * (residuals[index01 + 1] - r00y) +
      localU *
        localV *
        (r00y - residuals[index10 + 1] - residuals[index01 + 1] + residuals[index11 + 1]);

    const [a, b, c, d, e, f, g, h, i] = prepared.homography;
    const denominator = g * clampedU + h * clampedV + i;
    target.x = (a * clampedU + b * clampedV + c) / denominator + residualX;
    target.y = (d * clampedU + e * clampedV + f) / denominator + residualY;
    return target;
  };
}

/**
 * Map a normalized flat-output coordinate back into the photographed source.
 * The corner homography is exact; edited grid points contribute a bilinearly
 * interpolated residual on top of it.
 */
export function mapOutputToSource(grid: Grid, u: number, v: number): Point {
  return createOutputToSourceSampler(grid)(u, v);
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

/**
 * Detect crossed/folded grids and near-zero local scale. Validation samples
 * the actual projective-plus-residual map, not just the control polygons.
 */
export function validateGrid(grid: Grid, options: ValidateGridOptions = {}): GridValidation {
  const issues: GridIssue[] = [];
  const shape = inspectGridShape(grid);
  if (shape === null) {
    return {
      valid: false,
      issues: [{ code: "shape", message: "Grid must be rectangular and at least 2 x 2." }],
      minJacobianRatio: 0,
    };
  }

  for (let row = 0; row < shape.rows; row += 1) {
    for (let column = 0; column < shape.columns; column += 1) {
      if (!isFinitePoint(grid[row][column])) {
        issues.push({
          code: "non-finite",
          message: "Every grid point must have finite x and y coordinates.",
          row,
          column,
        });
      }
    }
  }
  if (issues.length > 0) return { valid: false, issues, minJacobianRatio: 0 };

  let prepared: PreparedGrid;
  try {
    prepared = prepareGrid(grid);
  } catch (error) {
    issues.push({
      code: "invalid-corners",
      message: error instanceof Error ? error.message : "The four corners are invalid.",
    });
    return { valid: false, issues, minJacobianRatio: 0 };
  }

  const samplesPerCell = options.samplesPerCell ?? 3;
  if (!Number.isInteger(samplesPerCell) || samplesPerCell < 2) {
    throw new RangeError("samplesPerCell must be an integer of at least 2.");
  }
  const compressionLimit = options.minJacobianRatio ?? DEFAULT_MIN_JACOBIAN_RATIO;
  if (!Number.isFinite(compressionLimit) || compressionLimit < 0 || compressionLimit >= 1) {
    throw new RangeError("minJacobianRatio must be finite and in the range [0, 1)." );
  }

  const jacobians: number[] = [];
  let foldedLocation: { row: number; column: number } | null = null;

  for (let row = 0; row < shape.rows - 1; row += 1) {
    for (let column = 0; column < shape.columns - 1; column += 1) {
      for (let sampleV = 0; sampleV < samplesPerCell; sampleV += 1) {
        let localV = sampleV / (samplesPerCell - 1);
        // Derivatives can jump at a residual-cell boundary. Sample the lower
        // side infinitesimally inside this cell; the next cell samples its own
        // upper side at localV=0.
        if (localV === 1 && row < shape.rows - 2) localV = 1 - 1e-7;
        const v = (row + localV) / (shape.rows - 1);
        for (let sampleU = 0; sampleU < samplesPerCell; sampleU += 1) {
          let localU = sampleU / (samplesPerCell - 1);
          if (localU === 1 && column < shape.columns - 2) localU = 1 - 1e-7;
          const u = (column + localU) / (shape.columns - 1);
          const sample = evaluatePreparedGrid(prepared, u, v);
          const determinant = sample.dxDu * sample.dyDv - sample.dxDv * sample.dyDu;
          if (!Number.isFinite(determinant) || determinant <= 0) {
            foldedLocation ??= { row, column };
          } else {
            jacobians.push(determinant);
          }
        }
      }
    }
  }

  if (foldedLocation !== null) {
    issues.push({
      code: "folded",
      message: "The grid folds or reverses direction in this region.",
      ...foldedLocation,
    });
  }

  const typicalJacobian = median(jacobians);
  const smallestJacobian = jacobians.length > 0 ? Math.min(...jacobians) : 0;
  const minJacobianRatio = typicalJacobian > 0 ? smallestJacobian / typicalJacobian : 0;

  if (foldedLocation === null && minJacobianRatio < compressionLimit) {
    issues.push({
      code: "extreme-compression",
      message: "The grid compresses a region too strongly for a stable correction.",
    });
  }

  return { valid: issues.length === 0, issues, minJacobianRatio };
}

function polylineLength(points: readonly Point[]): number {
  let length = 0;
  for (let index = 1; index < points.length; index += 1) {
    length += distance(points[index - 1], points[index]);
  }
  return length;
}

/**
 * Estimate a detail-preserving output size from the longest grid row/column.
 * An optional width/height ratio changes the rectangle while preserving the
 * estimated pixel area. The estimate never intentionally exceeds source area.
 */
export function estimateOutputSize(
  grid: Grid,
  sourceWidth: number,
  sourceHeight: number,
  aspect?: number,
): OutputSize {
  if (!Number.isFinite(sourceWidth) || !Number.isFinite(sourceHeight) || sourceWidth <= 0 || sourceHeight <= 0) {
    throw new RangeError("Source dimensions must be positive finite numbers.");
  }
  if (aspect !== undefined && (!Number.isFinite(aspect) || aspect <= 0)) {
    throw new RangeError("Aspect ratio must be a positive finite width/height value.");
  }

  const validation = validateGrid(grid);
  if (!validation.valid) {
    throw new RangeError(validation.issues[0]?.message ?? "Cannot estimate output size from an invalid grid.");
  }

  const shape = inspectGridShape(grid);
  if (shape === null) throw new TypeError("Grid must be rectangular.");

  const rowLengths = grid.map(polylineLength);
  const columnLengths = Array.from({ length: shape.columns }, (_, column) =>
    polylineLength(grid.map((row) => row[column])),
  );
  let width = Math.max(...rowLengths);
  let height = Math.max(...columnLengths);

  if (!(width > 0) || !(height > 0)) {
    throw new RangeError("The grid does not cover a measurable output area.");
  }

  const sourceArea = sourceWidth * sourceHeight;
  const measuredArea = width * height;
  if (measuredArea > sourceArea) {
    const scale = Math.sqrt(sourceArea / measuredArea);
    width *= scale;
    height *= scale;
  }

  if (aspect !== undefined) {
    const area = width * height;
    width = Math.sqrt(area * aspect);
    height = width / aspect;
  }

  return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
}

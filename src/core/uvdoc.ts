import * as ort from "onnxruntime-web/wasm";
import {
  createOutputToSourceSampler,
  createProjectiveGrid,
  getGridCorners,
  validateGrid,
  type Grid,
  type Point,
} from "./geometry";
import { warpImageData, type ImageDataLike } from "./warp";

const MODEL_WIDTH = 488;
const MODEL_HEIGHT = 712;
const EDIT_GRID_SIZE = 5;
const GRID_OUTPUT_NAME = "p2o.pd_op.add.41.0";

export type CurveProgress = {
  phase: "download" | "prepare" | "infer" | "finish";
  progress?: number;
};

export type UvdocOptions = {
  modelUrl: string;
  onProgress?: (event: CurveProgress) => void;
};

let sessionPromise: Promise<ort.InferenceSession> | null = null;
let loadedModelUrl: string | null = null;

async function downloadModel(
  url: string,
  onProgress?: (event: CurveProgress) => void,
): Promise<Uint8Array> {
  const response = await fetch(url, { cache: "force-cache", credentials: "same-origin" });
  if (!response.ok) throw new Error(`補正モデルを読み込めませんでした (${response.status})。`);
  const total = Number(response.headers.get("content-length")) || 0;
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    onProgress?.({ phase: "download", progress: 1 });
    return bytes;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
    onProgress?.({
      phase: "download",
      progress: total > 0 ? Math.min(1, received / total) : undefined,
    });
  }
  const result = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

async function getSession(options: UvdocOptions): Promise<ort.InferenceSession> {
  if (sessionPromise !== null && loadedModelUrl === options.modelUrl) return sessionPromise;
  loadedModelUrl = options.modelUrl;
  ort.env.wasm.numThreads = 1;
  sessionPromise = (async () => {
    const model = await downloadModel(options.modelUrl, options.onProgress);
    return ort.InferenceSession.create(model, {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
    });
  })().catch((error) => {
    sessionPromise = null;
    loadedModelUrl = null;
    throw error;
  });
  return sessionPromise;
}

function toBgrTensor(image: ImageDataLike): ort.Tensor {
  const planeSize = image.width * image.height;
  const values = new Float32Array(planeSize * 3);
  for (let pixel = 0; pixel < planeSize; pixel += 1) {
    const sourceOffset = pixel * 4;
    values[pixel] = image.data[sourceOffset + 2] / 255;
    values[planeSize + pixel] = image.data[sourceOffset + 1] / 255;
    values[planeSize * 2 + pixel] = image.data[sourceOffset] / 255;
  }
  return new ort.Tensor("float32", values, [1, 3, image.height, image.width]);
}

function bilinearChannel(
  values: Float32Array,
  channel: number,
  rows: number,
  columns: number,
  u: number,
  v: number,
): number {
  const x = u * (columns - 1);
  const y = v * (rows - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(columns - 1, x0 + 1);
  const y1 = Math.min(rows - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const plane = rows * columns;
  const at = (row: number, column: number): number =>
    values[channel * plane + row * columns + column];
  return (
    at(y0, x0) * (1 - fx) * (1 - fy) +
    at(y0, x1) * fx * (1 - fy) +
    at(y1, x0) * (1 - fx) * fy +
    at(y1, x1) * fx * fy
  );
}

export function gridTensorToEditGrid(
  values: Float32Array,
  dimensions: readonly number[],
  baseline: Grid,
): Grid {
  if (dimensions.length !== 4 || dimensions[0] !== 1 || dimensions[1] !== 2) {
    throw new Error("曲面補正モデルが予期しない形の結果を返しました。");
  }
  const rows = dimensions[2];
  const columns = dimensions[3];
  if (values.length !== rows * columns * 2) {
    throw new Error("曲面補正モデルの結果が不完全です。");
  }
  const sampleBaseline = createOutputToSourceSampler(baseline);
  const proposed = Array.from({ length: EDIT_GRID_SIZE }, (_, row) =>
    Array.from({ length: EDIT_GRID_SIZE }, (_unused, column) => {
      const u = column / (EDIT_GRID_SIZE - 1);
      const v = row / (EDIT_GRID_SIZE - 1);
      const modelX = bilinearChannel(values, 0, rows, columns, u, v);
      const modelY = bilinearChannel(values, 1, rows, columns, u, v);
      return sampleBaseline((modelX + 1) / 2, (modelY + 1) / 2);
    }),
  );

  const last = EDIT_GRID_SIZE - 1;
  const baselineCorners = getGridCorners(baseline);
  proposed[0][0] = { ...baselineCorners[0] };
  proposed[0][last] = { ...baselineCorners[1] };
  proposed[last][last] = { ...baselineCorners[2] };
  proposed[last][0] = { ...baselineCorners[3] };

  if (validateGrid(proposed).valid) return proposed;

  // A bad prediction must never strand the user. Blend toward ordinary
  // perspective until the editable grid is stable, otherwise keep baseline.
  for (const strength of [0.75, 0.5, 0.25]) {
    const blended = baseline.map((baselineRow, row) =>
      baselineRow.map((point, column): Point => ({
        x: point.x + (proposed[row][column].x - point.x) * strength,
        y: point.y + (proposed[row][column].y - point.y) * strength,
      })),
    );
    if (validateGrid(blended).valid) return blended;
  }
  return baseline.map((row) => row.map((point) => ({ ...point })));
}

/** Runs UVDoc locally and returns a user-editable 5 x 5 inverse map. */
export async function proposeCurveWithUvdoc(
  source: ImageDataLike,
  currentGrid: Grid,
  options: UvdocOptions,
): Promise<Grid> {
  const baseline = createProjectiveGrid(getGridCorners(currentGrid), EDIT_GRID_SIZE);
  options.onProgress?.({ phase: "prepare", progress: 0 });
  const modelImage = warpImageData(source, baseline, MODEL_WIDTH, MODEL_HEIGHT, {
    validate: false,
    background: [255, 255, 255, 255],
  });
  options.onProgress?.({ phase: "prepare", progress: 1 });
  const session = await getSession(options);
  options.onProgress?.({ phase: "infer" });
  const tensor = toBgrTensor(modelImage);
  const outputs = await session.run({ image: tensor });
  tensor.dispose();
  const output = outputs[GRID_OUTPUT_NAME];
  if (output === undefined || !(output.data instanceof Float32Array)) {
    throw new Error("曲面補正モデルから格子を取得できませんでした。");
  }
  const result = gridTensorToEditGrid(output.data, output.dims, baseline);
  output.dispose();
  options.onProgress?.({ phase: "finish", progress: 1 });
  return result;
}

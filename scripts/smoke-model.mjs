import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import * as ort from "onnxruntime-web/wasm";

const MODEL_PATH = new URL("../public/models/uvdoc-grid.onnx", import.meta.url);
const EXPECTED_HASH = "c6a91a113ef8621002e7223ade45ebd3e09a02c2757d0b0cad99ad9856641221";
const OUTPUT_NAME = "p2o.pd_op.add.41.0";
const INPUT_SHAPE = [1, 3, 712, 488];

const model = new Uint8Array(await readFile(MODEL_PATH));
const actualHash = createHash("sha256").update(model).digest("hex");
if (actualHash !== EXPECTED_HASH) {
  throw new Error(`Unexpected model SHA-256: ${actualHash}`);
}

ort.env.wasm.numThreads = 1;
const session = await ort.InferenceSession.create(model, {
  executionProviders: ["wasm"],
  graphOptimizationLevel: "all",
});
const values = new Float32Array(INPUT_SHAPE.reduce((product, value) => product * value, 1));
values.fill(1);
const input = new ort.Tensor("float32", values, INPUT_SHAPE);
const outputs = await session.run({ image: input });
const output = outputs[OUTPUT_NAME];
if (output === undefined || output.dims.join("x") !== "1x2x45x31") {
  throw new Error(`Unexpected model output: ${output?.dims.join("x") ?? "missing"}`);
}
if (!Array.from(output.data).every(Number.isFinite)) {
  throw new Error("Model output contains a non-finite value.");
}

input.dispose();
output.dispose();
await session.release();
console.log(`UVDoc grid model OK (${actualHash.slice(0, 12)}…, 1x2x45x31)`);

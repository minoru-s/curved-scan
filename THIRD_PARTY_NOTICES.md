# Third-party notices

CurveScan bundles or depends on the following third-party software and model data. This file is informational; each component remains under its own license.

## UVDoc model

- Work: UVDoc: Neural Grid-based Document Unwarping
- Paper: https://arxiv.org/abs/2302.02887
- Original implementation: https://github.com/tanguymagne/UVDoc (MIT)
- ONNX distribution used as source: https://huggingface.co/PaddlePaddle/UVDoc_onnx (displayed as Apache-2.0)
- Original ONNX SHA-256: `54cab30dc2cf347b4f3d6971c833b1c3d84f5ef17280f1f6d15796bff20e63d6`
- Bundled derived grid-only ONNX SHA-256: `c6a91a113ef8621002e7223ade45ebd3e09a02c2757d0b0cad99ad9856641221`
- Apache-2.0 text: `public/models/LICENSE-APACHE-2.0.txt`

The bundled model removes the final image-resize and grid-sampling nodes and exposes the predicted 2D backward-mapping grid. No learned weights in the retained graph are intentionally changed.

## Runtime and UI dependencies

- ONNX Runtime Web — MIT License — https://github.com/microsoft/onnxruntime
- React and React DOM — MIT License — https://github.com/facebook/react
- Vite — MIT License — https://github.com/vitejs/vite
- Vitest — MIT License — https://github.com/vitest-dev/vitest

Full dependency versions are locked in `package-lock.json`; their license files are included in installed npm packages.

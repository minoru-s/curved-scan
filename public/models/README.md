# Bundled UVDoc grid model

`uvdoc-grid.onnx` is a derived, grid-only form of PaddlePaddle's UVDoc ONNX distribution. It accepts `image` as float32 BGR data with shape `[1, 3, 712, 488]` and exposes `p2o.pd_op.add.41.0` with shape `[1, 2, 45, 31]`.

- Source: https://huggingface.co/PaddlePaddle/UVDoc_onnx
- Source file: `inference.onnx`
- Source displayed license: Apache-2.0
- Source SHA-256: `54cab30dc2cf347b4f3d6971c833b1c3d84f5ef17280f1f6d15796bff20e63d6`
- Derived SHA-256: `c6a91a113ef8621002e7223ade45ebd3e09a02c2757d0b0cad99ad9856641221`
- Extraction script: `scripts/extract-uvdoc-grid.py`

The model predicts an initial curve proposal only. CurveScan keeps all 25 points editable and falls back to a manually editable perspective grid if inference or grid validation fails.

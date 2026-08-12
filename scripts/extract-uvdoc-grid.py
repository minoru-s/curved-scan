"""Extract UVDoc's normalized backward sampling grid from PaddlePaddle's ONNX.

The distributed model includes a final GridSample operation and returns a
raster image.  CurveScan instead consumes the grid so it can apply the same
mapping to the original high-resolution pixels and let users edit it.

Usage:
    python scripts/extract-uvdoc-grid.py INPUT.onnx OUTPUT.onnx

Requires the `onnx` Python package only for this one-time model preparation.
"""

from __future__ import annotations

import sys

import onnx
from onnx import helper


GRID_TENSOR_NAME = "p2o.pd_op.add.41.0"


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("usage: extract-uvdoc-grid.py INPUT.onnx OUTPUT.onnx")

    source_path, destination_path = sys.argv[1:]
    model = onnx.load(source_path)

    grid_index = next(
        index
        for index, node in enumerate(model.graph.node)
        if GRID_TENSOR_NAME in node.output
    )
    del model.graph.node[grid_index + 1 :]
    del model.graph.output[:]
    model.graph.output.append(
        helper.make_tensor_value_info(
            GRID_TENSOR_NAME,
            onnx.TensorProto.FLOAT,
            ["batch", 2, "grid_height", "grid_width"],
        )
    )
    model.graph.name = "UVDoc backward grid for CurveScan"
    onnx.checker.check_model(model)
    onnx.save(model, destination_path)


if __name__ == "__main__":
    main()

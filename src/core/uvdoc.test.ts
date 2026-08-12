import { describe, expect, it } from "vitest";
import { createProjectiveGrid } from "./geometry";
import { gridTensorToEditGrid } from "./uvdoc";

describe("gridTensorToEditGrid", () => {
  it("maps an identity normalized grid through the baseline", () => {
    const baseline = createProjectiveGrid(
      [
        { x: 10, y: 20 },
        { x: 110, y: 20 },
        { x: 110, y: 220 },
        { x: 10, y: 220 },
      ],
      5,
    );
    const rows = 3;
    const columns = 3;
    const data = new Float32Array(2 * rows * columns);
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        data[row * columns + column] = (column / (columns - 1)) * 2 - 1;
        data[rows * columns + row * columns + column] = (row / (rows - 1)) * 2 - 1;
      }
    }
    const result = gridTensorToEditGrid(data, [1, 2, rows, columns], baseline);
    expect(result[2][2].x).toBeCloseTo(60);
    expect(result[2][2].y).toBeCloseTo(120);
    expect(result[0][0]).toEqual({ x: 10, y: 20 });
    expect(result[4][4]).toEqual({ x: 110, y: 220 });
  });
});

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import {
  applyImageAdjustments,
  MODE_ADJUSTMENTS,
  type ImageAdjustments,
  type ScanMode,
} from "./core/adjustments";
import { proposeDocumentCorners } from "./core/autoDetect";
import {
  createProjectiveGrid,
  createUnitSquareHomography,
  estimateOutputSize,
  getGridCorners,
  transformPoint,
  validateGrid,
  type Corners,
  type Grid,
  type Point,
} from "./core/geometry";
import { createJpegPdf } from "./core/pdf";
import { fitImportSize } from "./core/importSize";
import { proposeCurveWithUvdoc, type CurveProgress } from "./core/uvdoc";
import { warpImageData, type ImageDataLike } from "./core/warp";

type SourceImage = {
  data: ImageData;
  name: string;
  mimeType: "image/jpeg" | "image/png";
  originalWidth: number;
  originalHeight: number;
};

type EditTool = "corners" | "outline" | "curve";
type WorkspaceView = "edit" | "compare";
type ExportFormat = "jpg" | "png" | "pdf";
type AspectPreset = "auto" | "paper" | "3:2" | "4:3" | "1:1" | "custom";
type Handle = { row: number; column: number };
type Pan = { x: number; y: number };
type PreviewPair = { before: ImageDataLike; after: ImageDataLike };

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
};

const GRID_SIZE = 5;
const MAX_PREVIEW_SIDE = 960;
const MAX_PREVIEW_PIXELS = 800_000;

function cloneGrid(grid: Grid): Grid {
  return grid.map((row) => row.map((point) => ({ ...point })));
}

function gridsEqual(left: Grid, right: Grid): boolean {
  return left.every((row, rowIndex) =>
    row.every(
      (point, columnIndex) =>
        point.x === right[rowIndex]?.[columnIndex]?.x &&
        point.y === right[rowIndex]?.[columnIndex]?.y,
    ),
  );
}

function isCornerHandle(handle: Handle): boolean {
  const last = GRID_SIZE - 1;
  return (
    (handle.row === 0 || handle.row === last) &&
    (handle.column === 0 || handle.column === last)
  );
}

function cornerIndex(handle: Handle): number {
  const last = GRID_SIZE - 1;
  if (handle.row === 0 && handle.column === 0) return 0;
  if (handle.row === 0 && handle.column === last) return 1;
  if (handle.row === last && handle.column === last) return 2;
  return 3;
}

function isBoundaryHandle(handle: Handle): boolean {
  const last = GRID_SIZE - 1;
  return (
    handle.row === 0 ||
    handle.column === 0 ||
    handle.row === last ||
    handle.column === last
  );
}

function moveGridHandle(grid: Grid, handle: Handle, nextPoint: Point): Grid {
  if (!isCornerHandle(handle)) {
    const next = cloneGrid(grid);
    next[handle.row][handle.column] = nextPoint;
    return next;
  }

  const oldCorners = getGridCorners(grid);
  const newCorners = oldCorners.map((point) => ({ ...point })) as Point[];
  newCorners[cornerIndex(handle)] = nextPoint;
  try {
    const oldHomography = createUnitSquareHomography(oldCorners);
    const newHomography = createUnitSquareHomography(newCorners);
    return grid.map((row, rowIndex) =>
      row.map((point, columnIndex) => {
        const u = columnIndex / (GRID_SIZE - 1);
        const v = rowIndex / (GRID_SIZE - 1);
        const oldBase = transformPoint(oldHomography, u, v);
        const newBase = transformPoint(newHomography, u, v);
        return {
          x: newBase.x + point.x - oldBase.x,
          y: newBase.y + point.y - oldBase.y,
        };
      }),
    );
  } catch {
    const next = cloneGrid(grid);
    next[handle.row][handle.column] = nextPoint;
    return next;
  }
}

function defaultCorners(width: number, height: number): Corners {
  const insetX = Math.max(2, width * 0.025);
  const insetY = Math.max(2, height * 0.025);
  return [
    { x: insetX, y: insetY },
    { x: width - 1 - insetX, y: insetY },
    { x: width - 1 - insetX, y: height - 1 - insetY },
    { x: insetX, y: height - 1 - insetY },
  ];
}

function stripExtension(name: string): string {
  const stripped = name.replace(/\.[^.]+$/u, "").trim();
  return stripped.length > 0 ? stripped : "scan";
}

function isAcceptedImage(file: File): file is File & { type: "image/jpeg" | "image/png" } {
  return (
    file.type === "image/jpeg" ||
    file.type === "image/png" ||
    (file.type === "" && /\.(?:jpe?g|png)$/iu.test(file.name))
  );
}

async function decodeImageFile(file: File): Promise<SourceImage> {
  if (!isAcceptedImage(file)) throw new Error("JPGまたはPNG画像を選択してください。");
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    const objectUrl = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.decoding = "async";
      image.src = objectUrl;
      await image.decode();
      const originalWidth = image.naturalWidth;
      const originalHeight = image.naturalHeight;
      const fitted = fitImportSize(originalWidth, originalHeight);
      const canvas = document.createElement("canvas");
      canvas.width = fitted.width;
      canvas.height = fitted.height;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (context === null) throw new Error("画像を読み込む準備ができませんでした。");
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      context.drawImage(image, 0, 0, fitted.width, fitted.height);
      return {
        data: context.getImageData(0, 0, canvas.width, canvas.height),
        name: file.name,
        mimeType: file.type === "image/png" ? "image/png" : "image/jpeg",
        originalWidth,
        originalHeight,
      };
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  try {
    const originalWidth = bitmap.width;
    const originalHeight = bitmap.height;
    const fitted = fitImportSize(originalWidth, originalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = fitted.width;
    canvas.height = fitted.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (context === null) throw new Error("画像を読み込む準備ができませんでした。");
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, fitted.width, fitted.height);
    return {
      data: context.getImageData(0, 0, canvas.width, canvas.height),
      name: file.name,
      mimeType: file.type === "image/png" ? "image/png" : "image/jpeg",
      originalWidth,
      originalHeight,
    };
  } finally {
    bitmap.close();
  }
}

function imageDataCanvas(image: ImageDataLike): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d");
  if (context === null) throw new Error("画像キャンバスを作成できませんでした。");
  const nativeImage = context.createImageData(image.width, image.height);
  nativeImage.data.set(image.data);
  context.putImageData(nativeImage, 0, 0);
  return canvas;
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  type: "image/jpeg" | "image/png",
  quality?: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob === null ? reject(new Error("画像を書き出せませんでした。")) : resolve(blob)),
      type,
      quality,
    );
  });
}

function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function modeName(mode: ScanMode): string {
  if (mode === "photo") return "写真";
  if (mode === "document") return "文書";
  return "本・冊子";
}

function resolveAspect(
  preset: AspectPreset,
  naturalWidth: number,
  naturalHeight: number,
  customWidth: number,
  customHeight: number,
): number | undefined {
  if (preset === "auto") return undefined;
  const landscape = naturalWidth >= naturalHeight;
  let portraitRatio: number;
  if (preset === "paper") portraitRatio = 1 / Math.SQRT2;
  else if (preset === "3:2") portraitRatio = 2 / 3;
  else if (preset === "4:3") portraitRatio = 3 / 4;
  else if (preset === "1:1") portraitRatio = 1;
  else portraitRatio = customWidth / customHeight;
  return landscape && portraitRatio !== 1 ? 1 / portraitRatio : portraitRatio;
}

async function warpImageInChunks(
  source: ImageDataLike,
  grid: Grid,
  width: number,
  height: number,
  adjustments: ImageAdjustments,
  onProgress: (progress: number) => void,
  signal: AbortSignal,
): Promise<ImageDataLike> {
  const output = new Uint8ClampedArray(width * height * 4);
  const rowsPerChunk = Math.max(16, Math.min(128, Math.floor(1_000_000 / width)));
  for (let y = 0; y < height; y += rowsPerChunk) {
    if (signal.aborted) throw new DOMException("Export cancelled", "AbortError");
    const tileHeight = Math.min(rowsPerChunk, height - y);
    const tile = warpImageData(source, grid, width, height, {
      tile: { x: 0, y, width, height: tileHeight },
      validate: false,
      background: [255, 255, 255, 255],
    });
    applyImageAdjustments(tile.data, adjustments);
    output.set(tile.data, y * width * 4);
    onProgress((y + tileHeight) / height);
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
  }
  return { width, height, data: output };
}

function modelProgressLabel(event: CurveProgress): string {
  if (event.phase === "download") {
    return event.progress === undefined
      ? "補正モデルを準備中…"
      : `補正モデルを準備中… ${Math.round(event.progress * 100)}%`;
  }
  if (event.phase === "prepare") return "紙面を解析用に整えています…";
  if (event.phase === "infer") return "曲面を端末内で推定しています…";
  return "補正結果を整えています…";
}

function useElementSize(ref: RefObject<HTMLElement | null>): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const update = (): void => {
      const rect = element.getBoundingClientRect();
      setSize({ width: Math.round(rect.width), height: Math.round(rect.height) });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

type EditorCanvasProps = {
  source: SourceImage;
  grid: Grid;
  tool: EditTool;
  zoom: number;
  pan: Pan;
  invalid: boolean;
  onPanChange: (pan: Pan) => void;
  onGridChange: (grid: Grid) => void;
  onGridCommit: (grid: Grid, previous: Grid) => void;
};

function EditorCanvas({
  source,
  grid,
  tool,
  zoom,
  pan,
  invalid,
  onPanChange,
  onGridChange,
  onGridCommit,
}: EditorCanvasProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const size = useElementSize(wrapperRef);
  const sourceCanvas = useMemo(() => imageDataCanvas(source.data), [source]);
  const [selected, setSelected] = useState<Handle>({ row: 0, column: 0 });
  const [interactionVersion, setInteractionVersion] = useState(0);
  const dragRef = useRef<
    | {
        kind: "handle";
        handle: Handle;
        startGrid: Grid;
        latestGrid: Grid;
        pointer: Point;
      }
    | { kind: "pan"; startPointer: Point; startPan: Pan }
    | null
  >(null);

  const transform = useMemo(() => {
    const availableWidth = Math.max(1, size.width - 52);
    const availableHeight = Math.max(1, size.height - 52);
    const fit = Math.min(
      availableWidth / source.data.width,
      availableHeight / source.data.height,
    );
    const scale = fit * zoom;
    return {
      scale,
      x: (size.width - source.data.width * scale) / 2 + pan.x,
      y: (size.height - source.data.height * scale) / 2 + pan.y,
    };
  }, [pan.x, pan.y, size.height, size.width, source.data.height, source.data.width, zoom]);

  const isVisible = useCallback(
    (handle: Handle): boolean => {
      if (tool === "curve") return true;
      if (tool === "outline") return isBoundaryHandle(handle);
      return isCornerHandle(handle);
    },
    [tool],
  );

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null || size.width <= 0 || size.height <= 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(size.width * dpr));
    canvas.height = Math.max(1, Math.round(size.height * dpr));
    canvas.style.width = `${size.width}px`;
    canvas.style.height = `${size.height}px`;
    const context = canvas.getContext("2d");
    if (context === null) return;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, size.width, size.height);
    context.fillStyle = "#e8eaee";
    context.fillRect(0, 0, size.width, size.height);

    context.save();
    context.shadowColor = "rgba(20, 28, 44, 0.18)";
    context.shadowBlur = 22;
    context.shadowOffsetY = 8;
    context.drawImage(
      sourceCanvas,
      transform.x,
      transform.y,
      source.data.width * transform.scale,
      source.data.height * transform.scale,
    );
    context.restore();

    const screenPoint = (point: Point): Point => ({
      x: transform.x + point.x * transform.scale,
      y: transform.y + point.y * transform.scale,
    });
    const strokePath = (points: Point[], color: string, width: number): void => {
      context.beginPath();
      points.forEach((point, index) => {
        const screen = screenPoint(point);
        if (index === 0) context.moveTo(screen.x, screen.y);
        else context.lineTo(screen.x, screen.y);
      });
      context.strokeStyle = color;
      context.lineWidth = width;
      context.stroke();
    };

    if (tool === "curve") {
      for (let row = 0; row < GRID_SIZE; row += 1) {
        strokePath(grid[row], invalid ? "rgba(211,57,57,.6)" : "rgba(0,113,227,.48)", 1);
      }
      for (let column = 0; column < GRID_SIZE; column += 1) {
        strokePath(
          grid.map((row) => row[column]),
          invalid ? "rgba(211,57,57,.6)" : "rgba(0,113,227,.48)",
          1,
        );
      }
    }

    const boundary = [
      ...grid[0],
      ...grid.slice(1).map((row) => row[GRID_SIZE - 1]),
      ...[...grid[GRID_SIZE - 1]].reverse().slice(1),
      ...[...grid].reverse().slice(1, -1).map((row) => row[0]),
      grid[0][0],
    ];
    strokePath(boundary, invalid ? "#d33939" : "#0071e3", 2.25);

    for (let row = 0; row < GRID_SIZE; row += 1) {
      for (let column = 0; column < GRID_SIZE; column += 1) {
        const handle = { row, column };
        if (!isVisible(handle)) continue;
        const screen = screenPoint(grid[row][column]);
        const corner = isCornerHandle(handle);
        const active = selected.row === row && selected.column === column;
        const radius = corner ? 7.5 : tool === "curve" ? 5 : 6;
        context.beginPath();
        context.arc(screen.x, screen.y, radius, 0, Math.PI * 2);
        context.fillStyle = active ? "#0b63ce" : corner ? "#ffffff" : "#f7fbff";
        context.fill();
        context.strokeStyle = invalid ? "#d33939" : "#0071e3";
        context.lineWidth = active ? 3 : 2;
        context.stroke();
      }
    }

    const drag = dragRef.current;
    if (drag?.kind === "handle") {
      const point = drag.latestGrid[drag.handle.row][drag.handle.column];
      const loupeSize = 124;
      const loupeX = Math.min(size.width - loupeSize / 2 - 12, drag.pointer.x + 78);
      const loupeY = Math.max(loupeSize / 2 + 12, drag.pointer.y - 82);
      const sourceSpan = 70 / Math.max(0.5, zoom);
      context.save();
      context.beginPath();
      context.arc(loupeX, loupeY, loupeSize / 2, 0, Math.PI * 2);
      context.clip();
      context.fillStyle = "white";
      context.fillRect(loupeX - loupeSize / 2, loupeY - loupeSize / 2, loupeSize, loupeSize);
      context.imageSmoothingEnabled = false;
      context.drawImage(
        sourceCanvas,
        point.x - sourceSpan / 2,
        point.y - sourceSpan / 2,
        sourceSpan,
        sourceSpan,
        loupeX - loupeSize / 2,
        loupeY - loupeSize / 2,
        loupeSize,
        loupeSize,
      );
      context.strokeStyle = "rgba(0,113,227,.85)";
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(loupeX - 13, loupeY);
      context.lineTo(loupeX + 13, loupeY);
      context.moveTo(loupeX, loupeY - 13);
      context.lineTo(loupeX, loupeY + 13);
      context.stroke();
      context.restore();
      context.beginPath();
      context.arc(loupeX, loupeY, loupeSize / 2, 0, Math.PI * 2);
      context.strokeStyle = "white";
      context.lineWidth = 5;
      context.stroke();
      context.strokeStyle = "#0071e3";
      context.lineWidth = 2;
      context.stroke();
    }
  }, [
    grid,
    interactionVersion,
    invalid,
    isVisible,
    selected.column,
    selected.row,
    size.height,
    size.width,
    source.data.height,
    source.data.width,
    sourceCanvas,
    tool,
    transform,
    zoom,
  ]);

  const pointFromEvent = (event: ReactPointerEvent<HTMLCanvasElement>): Point => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const sourcePoint = (screen: Point): Point => ({
    x: Math.max(0, Math.min(source.data.width - 1, (screen.x - transform.x) / transform.scale)),
    y: Math.max(0, Math.min(source.data.height - 1, (screen.y - transform.y) / transform.scale)),
  });

  const findHandle = (screen: Point): Handle | null => {
    let closest: { handle: Handle; distance: number } | null = null;
    for (let row = 0; row < GRID_SIZE; row += 1) {
      for (let column = 0; column < GRID_SIZE; column += 1) {
        const handle = { row, column };
        if (!isVisible(handle)) continue;
        const point = grid[row][column];
        const distance = Math.hypot(
          transform.x + point.x * transform.scale - screen.x,
          transform.y + point.y * transform.scale - screen.y,
        );
        if (distance <= 16 && (closest === null || distance < closest.distance)) {
          closest = { handle, distance };
        }
      }
    }
    return closest?.handle ?? null;
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    const pointer = pointFromEvent(event);
    const handle = findHandle(pointer);
    if (handle !== null) {
      setSelected(handle);
      dragRef.current = {
        kind: "handle",
        handle,
        startGrid: cloneGrid(grid),
        latestGrid: cloneGrid(grid),
        pointer,
      };
    } else {
      dragRef.current = { kind: "pan", startPointer: pointer, startPan: { ...pan } };
    }
    setInteractionVersion((value) => value + 1);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const drag = dragRef.current;
    if (drag === null) return;
    const pointer = pointFromEvent(event);
    if (drag.kind === "pan") {
      onPanChange({
        x: drag.startPan.x + pointer.x - drag.startPointer.x,
        y: drag.startPan.y + pointer.y - drag.startPointer.y,
      });
      return;
    }
    drag.pointer = pointer;
    drag.latestGrid = moveGridHandle(drag.startGrid, drag.handle, sourcePoint(pointer));
    onGridChange(drag.latestGrid);
    setInteractionVersion((value) => value + 1);
  };

  const finishPointer = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const drag = dragRef.current;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragRef.current = null;
    if (drag?.kind === "handle" && !gridsEqual(drag.startGrid, drag.latestGrid)) {
      onGridCommit(drag.latestGrid, drag.startGrid);
    }
    setInteractionVersion((value) => value + 1);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLCanvasElement>): void => {
    const deltas: Record<string, Point> = {
      ArrowLeft: { x: -1, y: 0 },
      ArrowRight: { x: 1, y: 0 },
      ArrowUp: { x: 0, y: -1 },
      ArrowDown: { x: 0, y: 1 },
    };
    const delta = deltas[event.key];
    if (delta === undefined || !isVisible(selected)) return;
    event.preventDefault();
    const amount = event.shiftKey ? 10 : 1;
    const point = grid[selected.row][selected.column];
    const next = moveGridHandle(grid, selected, {
      x: Math.max(0, Math.min(source.data.width - 1, point.x + delta.x * amount)),
      y: Math.max(0, Math.min(source.data.height - 1, point.y + delta.y * amount)),
    });
    onGridChange(next);
    onGridCommit(next, grid);
  };

  return (
    <div className="editor-canvas-wrap" ref={wrapperRef}>
      <canvas
        ref={canvasRef}
        className="editor-canvas"
        tabIndex={0}
        aria-label="紙面補正エリア。制御点をドラッグするか、選択後に矢印キーで移動できます。"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finishPointer}
        onPointerCancel={finishPointer}
        onKeyDown={onKeyDown}
      />
      <div className="canvas-hint" aria-hidden="true">
        点をドラッグ · 余白をドラッグして移動
      </div>
    </div>
  );
}

function CompareCanvas({ preview, split }: { preview: PreviewPair; split: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    canvas.width = preview.after.width;
    canvas.height = preview.after.height;
    const context = canvas.getContext("2d");
    if (context === null) return;
    const before = imageDataCanvas(preview.before);
    const after = imageDataCanvas(preview.after);
    context.drawImage(before, 0, 0);
    context.save();
    context.beginPath();
    context.rect(0, 0, canvas.width * (split / 100), canvas.height);
    context.clip();
    context.drawImage(after, 0, 0);
    context.restore();
    const lineX = Math.round(canvas.width * (split / 100));
    context.strokeStyle = "rgba(255,255,255,.96)";
    context.lineWidth = Math.max(2, canvas.width / 500);
    context.beginPath();
    context.moveTo(lineX, 0);
    context.lineTo(lineX, canvas.height);
    context.stroke();
  }, [preview, split]);
  return <canvas className="compare-canvas" ref={canvasRef} aria-label="曲面補正の比較画像" />;
}

function EmptyState({ onFile }: { onFile: (file: File) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file !== undefined) onFile(file);
  };
  return (
    <main className="empty-shell">
      <section
        className={`drop-card ${dragging ? "is-dragging" : ""}`}
        onDragEnter={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragOver={(event) => event.preventDefault()}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <div className="drop-icon" aria-hidden="true">
          <span />
        </div>
        <p className="eyebrow">CURVED DOCUMENT SCANNER</p>
        <h1>紙のカーブまで、<br />まっすぐに。</h1>
        <p className="empty-copy">
          プリント写真、文書、本のページをブラウザだけで補正します。画像が外部へ送信されることはありません。
        </p>
        <button className="primary-button large" onClick={() => inputRef.current?.click()}>
          画像を選ぶ
        </button>
        <p className="drop-note">またはここにドロップ · JPG / PNG · 大きな画像は自動縮小</p>
        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,.jpg,.jpeg,.png"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file !== undefined) onFile(file);
            event.target.value = "";
          }}
        />
      </section>
      <section className="feature-row" aria-label="主な特徴">
        <div><span>01</span><strong>曲面を補正</strong><p>台形だけでなく、5×5の格子で湾曲を整えます。</p></div>
        <div><span>02</span><strong>手動で確実に</strong><p>四隅・輪郭・内部の点をいつでも修正できます。</p></div>
        <div><span>03</span><strong>端末内で完結</strong><p>解析からJPG・PNG・PDF保存までローカル処理です。</p></div>
      </section>
    </main>
  );
}

export default function App() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState<SourceImage | null>(null);
  const [grid, setGrid] = useState<Grid | null>(null);
  const [initialGrid, setInitialGrid] = useState<Grid | null>(null);
  const [past, setPast] = useState<Grid[]>([]);
  const [future, setFuture] = useState<Grid[]>([]);
  const [tool, setTool] = useState<EditTool>("corners");
  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>("edit");
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Pan>({ x: 0, y: 0 });
  const [scanMode, setScanMode] = useState<ScanMode>("photo");
  const [adjustments, setAdjustments] = useState<ImageAdjustments>(MODE_ADJUSTMENTS.photo);
  const [aspectPreset, setAspectPreset] = useState<AspectPreset>("auto");
  const [customAspectWidth, setCustomAspectWidth] = useState(210);
  const [customAspectHeight, setCustomAspectHeight] = useState(297);
  const [exportFormat, setExportFormat] = useState<ExportFormat>("jpg");
  const [loadStatus, setLoadStatus] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [autoStatus, setAutoStatus] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewPair | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [compareSplit, setCompareSplit] = useState(52);
  const [exportProgress, setExportProgress] = useState<number | null>(null);
  const [installPrompt, setInstallPrompt] = useState<InstallPromptEvent | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const autoGenerationRef = useRef(0);
  const previewGenerationRef = useRef(0);

  const validation = useMemo(
    () => (grid === null ? null : validateGrid(grid)),
    [grid],
  );

  const naturalSize = useMemo(() => {
    if (source === null || grid === null || validation?.valid !== true) return null;
    try {
      return estimateOutputSize(grid, source.data.width, source.data.height);
    } catch {
      return null;
    }
  }, [grid, source, validation?.valid]);

  const outputSize = useMemo(() => {
    if (source === null || grid === null || naturalSize === null) return null;
    const aspect = resolveAspect(
      aspectPreset,
      naturalSize.width,
      naturalSize.height,
      customAspectWidth,
      customAspectHeight,
    );
    try {
      return estimateOutputSize(grid, source.data.width, source.data.height, aspect);
    } catch {
      return null;
    }
  }, [
    aspectPreset,
    customAspectHeight,
    customAspectWidth,
    grid,
    naturalSize,
    source,
  ]);

  const commitGrid = useCallback((next: Grid, previous: Grid): void => {
    if (gridsEqual(next, previous)) return;
    setGrid(cloneGrid(next));
    setPast((items) => [...items.slice(-39), cloneGrid(previous)]);
    setFuture([]);
  }, []);

  const undo = useCallback((): void => {
    if (grid === null || past.length === 0) return;
    const previous = past[past.length - 1];
    setPast((items) => items.slice(0, -1));
    setFuture((items) => [cloneGrid(grid), ...items].slice(0, 40));
    setGrid(cloneGrid(previous));
  }, [grid, past]);

  const redo = useCallback((): void => {
    if (grid === null || future.length === 0) return;
    const next = future[0];
    setFuture((items) => items.slice(1));
    setPast((items) => [...items.slice(-39), cloneGrid(grid)]);
    setGrid(cloneGrid(next));
  }, [future, grid]);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (event.key.toLowerCase() !== "z") return;
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [redo, undo]);

  useEffect(() => {
    const onInstallPrompt = (event: Event): void => {
      event.preventDefault();
      setInstallPrompt(event as InstallPromptEvent);
    };
    const onInstalled = (): void => setInstallPrompt(null);
    window.addEventListener("beforeinstallprompt", onInstallPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onInstallPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  const installApp = async (): Promise<void> => {
    if (installPrompt === null) return;
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    setInstallPrompt(null);
    if (choice.outcome === "accepted") setNotice("CurveScanをアプリとして追加しました。");
  };

  const loadFile = useCallback(async (file: File): Promise<void> => {
    autoGenerationRef.current += 1;
    setLoadStatus("画像を端末内で読み込んでいます…");
    setNotice(null);
    try {
      const decoded = await decodeImageFile(file);
      setLoadStatus("紙面の輪郭を探しています…");
      const proposal = proposeDocumentCorners(decoded.data);
      const corners = proposal?.corners ?? defaultCorners(decoded.data.width, decoded.data.height);
      const nextGrid = createProjectiveGrid(corners, GRID_SIZE);
      setSource(decoded);
      setGrid(nextGrid);
      setInitialGrid(cloneGrid(nextGrid));
      setPast([]);
      setFuture([]);
      setTool("corners");
      setWorkspaceView("edit");
      setZoom(1);
      setPan({ x: 0, y: 0 });
      setPreview(null);
      setScanMode("photo");
      setAdjustments(MODE_ADJUSTMENTS.photo);
      const downscaled =
        decoded.originalWidth !== decoded.data.width ||
        decoded.originalHeight !== decoded.data.height;
      const resizeNotice = downscaled
        ? `元画像 ${decoded.originalWidth.toLocaleString()} × ${decoded.originalHeight.toLocaleString()} pxを、処理用に ${decoded.data.width.toLocaleString()} × ${decoded.data.height.toLocaleString()} pxへ高品質縮小しました。 `
        : "";
      setNotice(
        resizeNotice +
          (proposal === null
            ? "輪郭を確定できなかったため、画像端の内側に四隅を置きました。四隅を確認してください。"
            : `輪郭を自動提案しました（確信度 ${Math.round(proposal.confidence * 100)}%）。四隅を確認してください。`),
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "画像を読み込めませんでした。");
    } finally {
      setLoadStatus(null);
    }
  }, []);

  const redetectOutline = (): void => {
    if (source === null || grid === null) return;
    const proposal = proposeDocumentCorners(source.data);
    const corners = proposal?.corners ?? defaultCorners(source.data.width, source.data.height);
    const next = createProjectiveGrid(corners, GRID_SIZE);
    commitGrid(next, grid);
    setTool("corners");
    setNotice(
      proposal === null
        ? "輪郭を確定できませんでした。四隅を手動で合わせてください。"
        : "輪郭を再提案しました。四隅を確認してください。",
    );
  };

  const runAutoCurve = async (): Promise<void> => {
    if (source === null || grid === null || validation?.valid !== true || autoStatus !== null) return;
    const generation = ++autoGenerationRef.current;
    const startingGrid = cloneGrid(grid);
    setAutoStatus("補正モデルを準備しています…");
    setNotice(null);
    try {
      const modelUrl = new URL(
        `${import.meta.env.BASE_URL}models/uvdoc-grid.onnx`,
        window.location.href,
      ).href;
      const proposed = await proposeCurveWithUvdoc(source.data, startingGrid, {
        modelUrl,
        onProgress: (event) => {
          if (autoGenerationRef.current === generation) setAutoStatus(modelProgressLabel(event));
        },
      });
      if (autoGenerationRef.current !== generation) return;
      commitGrid(proposed, startingGrid);
      setTool("curve");
      setNotice("曲面を自動提案しました。格子を動かして微調整できます。");
    } catch (error) {
      if (autoGenerationRef.current !== generation) return;
      setNotice(
        `${error instanceof Error ? error.message : "曲面を自動補正できませんでした。"} 手動補正はそのまま利用できます。`,
      );
    } finally {
      if (autoGenerationRef.current === generation) setAutoStatus(null);
    }
  };

  const resetCurve = (): void => {
    if (grid === null) return;
    const next = createProjectiveGrid(getGridCorners(grid), GRID_SIZE);
    commitGrid(next, grid);
    setNotice("曲面の調整を外し、四隅だけの補正に戻しました。");
  };

  const resetAll = (): void => {
    if (grid === null || initialGrid === null) return;
    commitGrid(initialGrid, grid);
    setTool("corners");
    setNotice("最初の輪郭提案へ戻しました。");
  };

  useEffect(() => {
    if (
      workspaceView !== "compare" ||
      source === null ||
      grid === null ||
      outputSize === null ||
      validation?.valid !== true
    ) {
      return;
    }
    const generation = ++previewGenerationRef.current;
    setPreviewBusy(true);
    const timer = window.setTimeout(() => {
      try {
        const scale = Math.min(
          1,
          MAX_PREVIEW_SIDE / Math.max(outputSize.width, outputSize.height),
          Math.sqrt(MAX_PREVIEW_PIXELS / (outputSize.width * outputSize.height)),
        );
        const width = Math.max(1, Math.round(outputSize.width * scale));
        const height = Math.max(1, Math.round(outputSize.height * scale));
        const baseline = createProjectiveGrid(getGridCorners(grid), GRID_SIZE);
        const before = warpImageData(source.data, baseline, width, height, {
          validate: false,
          background: [255, 255, 255, 255],
        });
        const after = warpImageData(source.data, grid, width, height, {
          validate: false,
          background: [255, 255, 255, 255],
        });
        applyImageAdjustments(before.data, adjustments);
        applyImageAdjustments(after.data, adjustments);
        if (previewGenerationRef.current === generation) setPreview({ before, after });
      } catch (error) {
        if (previewGenerationRef.current === generation) {
          setNotice(error instanceof Error ? error.message : "比較画像を作成できませんでした。");
        }
      } finally {
        if (previewGenerationRef.current === generation) setPreviewBusy(false);
      }
    }, 80);
    return () => window.clearTimeout(timer);
  }, [adjustments, grid, outputSize, source, validation?.valid, workspaceView]);

  const exportImage = async (): Promise<void> => {
    if (
      source === null ||
      grid === null ||
      outputSize === null ||
      validation?.valid !== true ||
      exportProgress !== null
    ) {
      return;
    }
    const controller = new AbortController();
    exportAbortRef.current = controller;
    setExportProgress(0);
    setNotice(null);
    try {
      const corrected = await warpImageInChunks(
        source.data,
        grid,
        outputSize.width,
        outputSize.height,
        adjustments,
        (progress) => setExportProgress(progress * 0.82),
        controller.signal,
      );
      setExportProgress(0.88);
      const correctedCanvas = imageDataCanvas(corrected);
      const flattened = document.createElement("canvas");
      flattened.width = corrected.width;
      flattened.height = corrected.height;
      const flattenedContext = flattened.getContext("2d");
      if (flattenedContext === null) throw new Error("書き出しキャンバスを作成できませんでした。");
      flattenedContext.fillStyle = "#ffffff";
      flattenedContext.fillRect(0, 0, flattened.width, flattened.height);
      flattenedContext.drawImage(correctedCanvas, 0, 0);
      const baseName = `${stripExtension(source.name)}-corrected`;

      if (exportFormat === "png") {
        const blob = await canvasToBlob(correctedCanvas, "image/png");
        downloadBlob(blob, `${baseName}.png`);
      } else {
        const jpeg = await canvasToBlob(flattened, "image/jpeg", 0.94);
        if (exportFormat === "jpg") downloadBlob(jpeg, `${baseName}.jpg`);
        else {
          const pdf = await createJpegPdf(
            jpeg,
            corrected.width >= corrected.height
              ? { pageWidthPoints: 842 }
              : { pageHeightPoints: 842 },
          );
          downloadBlob(pdf, `${baseName}.pdf`);
        }
      }
      setExportProgress(1);
      setNotice(`${exportFormat.toUpperCase()}を保存しました。`);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        setNotice("書き出しをキャンセルしました。");
      } else {
        setNotice(error instanceof Error ? error.message : "書き出しに失敗しました。");
      }
    } finally {
      exportAbortRef.current = null;
      window.setTimeout(() => setExportProgress(null), 350);
    }
  };

  const selectScanMode = (mode: ScanMode): void => {
    setScanMode(mode);
    setAdjustments(MODE_ADJUSTMENTS[mode]);
  };

  const onFileInput = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    if (file !== undefined) void loadFile(file);
    event.target.value = "";
  };

  return (
    <div className="app-shell">
      <header className="app-header">
        <button className="brand" onClick={() => fileInputRef.current?.click()}>
          <img
            className="brand-mark"
            src={`${import.meta.env.BASE_URL}icons/icon-192.png`}
            alt=""
            aria-hidden="true"
          />
          <span>CurveScan</span>
        </button>
        <div className="header-actions">
          {installPrompt !== null && (
            <button className="quiet-button install-button" onClick={() => void installApp()}>
              アプリとして追加
            </button>
          )}
          <span className="privacy-badge"><i />画像は端末内だけで処理</span>
          {source !== null && (
            <button className="quiet-button" onClick={() => fileInputRef.current?.click()}>
              別の画像を開く
            </button>
          )}
        </div>
        <input
          ref={fileInputRef}
          hidden
          type="file"
          accept="image/jpeg,image/png,.jpg,.jpeg,.png"
          onChange={onFileInput}
        />
      </header>

      {source === null || grid === null ? (
        <EmptyState onFile={(file) => void loadFile(file)} />
      ) : (
        <main className="workspace">
          <section className="work-area">
            <div className="workspace-toolbar">
              <div className="view-switch" role="tablist" aria-label="表示">
                <button
                  role="tab"
                  aria-selected={workspaceView === "edit"}
                  className={workspaceView === "edit" ? "active" : ""}
                  onClick={() => setWorkspaceView("edit")}
                >
                  範囲を調整
                </button>
                <button
                  role="tab"
                  aria-selected={workspaceView === "compare"}
                  className={workspaceView === "compare" ? "active" : ""}
                  onClick={() => setWorkspaceView("compare")}
                >
                  補正を比較
                </button>
              </div>
              <div className="toolbar-cluster">
                <button className="icon-button" title="取り消す" disabled={past.length === 0} onClick={undo}>↶</button>
                <button className="icon-button" title="やり直す" disabled={future.length === 0} onClick={redo}>↷</button>
                <span className="toolbar-divider" />
                <button className="icon-button text-icon" title="縮小" onClick={() => setZoom((value) => Math.max(0.5, value - 0.15))}>−</button>
                <span className="zoom-value">{Math.round(zoom * 100)}%</span>
                <button className="icon-button text-icon" title="拡大" onClick={() => setZoom((value) => Math.min(4, value + 0.15))}>＋</button>
                <button className="fit-button" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}>全体</button>
              </div>
            </div>

            <div className="stage">
              {workspaceView === "edit" ? (
                <EditorCanvas
                  source={source}
                  grid={grid}
                  tool={tool}
                  zoom={zoom}
                  pan={pan}
                  invalid={validation?.valid === false}
                  onPanChange={setPan}
                  onGridChange={setGrid}
                  onGridCommit={commitGrid}
                />
              ) : (
                <div className="compare-stage">
                  {previewBusy && <div className="stage-loading"><span />比較画像を作成中…</div>}
                  {!previewBusy && preview !== null && <CompareCanvas preview={preview} split={compareSplit} />}
                  {!previewBusy && preview === null && <p>比較画像を準備できませんでした。</p>}
                  <div className="compare-label left">曲面補正</div>
                  <div className="compare-label right">台形補正のみ</div>
                  <label className="compare-slider">
                    <span className="visually-hidden">比較位置</span>
                    <input
                      type="range"
                      min="0"
                      max="100"
                      value={compareSplit}
                      onChange={(event) => setCompareSplit(Number(event.target.value))}
                    />
                  </label>
                </div>
              )}
              {validation?.valid === false && (
                <div className="grid-warning" role="alert">
                  格子が交差しています。赤い部分を戻すと保存できます。
                </div>
              )}
              {autoStatus !== null && (
                <div className="stage-loading model-loading" role="status"><span />{autoStatus}</div>
              )}
            </div>

            <div className="status-strip">
              <span>{source.name}</span>
              <span>
                {source.data.width.toLocaleString()} × {source.data.height.toLocaleString()} px
                {(source.originalWidth !== source.data.width || source.originalHeight !== source.data.height) &&
                  `（元 ${source.originalWidth.toLocaleString()} × ${source.originalHeight.toLocaleString()}）`}
              </span>
              {outputSize !== null && <span>出力 {outputSize.width.toLocaleString()} × {outputSize.height.toLocaleString()} px</span>}
              <span>{modeName(scanMode)}モード</span>
            </div>
          </section>

          <aside className="inspector" aria-label="補正設定">
            <div className="inspector-scroll">
              <section className="panel-section">
                <div className="section-heading"><span>1</span><div><h2>原稿の種類</h2><p>色補正の強さを選びます</p></div></div>
                <div className="mode-grid">
                  {(["photo", "document", "book"] as const).map((mode) => (
                    <button
                      key={mode}
                      className={scanMode === mode ? "selected" : ""}
                      aria-pressed={scanMode === mode}
                      onClick={() => selectScanMode(mode)}
                    >
                      <i className={`mode-icon ${mode}`} aria-hidden="true" />
                      {modeName(mode)}
                    </button>
                  ))}
                </div>
              </section>

              <section className="panel-section">
                <div className="section-heading"><span>2</span><div><h2>紙面の形</h2><p>自動提案のあと手動で修正できます</p></div></div>
                <div className="button-row">
                  <button className="secondary-button" onClick={redetectOutline}>輪郭を再検出</button>
                  <button className="secondary-button accent" disabled={autoStatus !== null || validation?.valid !== true} onClick={() => void runAutoCurve()}>
                    曲面を自動補正
                  </button>
                </div>
                <div className="tool-tabs" role="group" aria-label="手動補正モード">
                  <button className={tool === "corners" ? "active" : ""} onClick={() => { setTool("corners"); setWorkspaceView("edit"); }}>四隅</button>
                  <button className={tool === "outline" ? "active" : ""} onClick={() => { setTool("outline"); setWorkspaceView("edit"); }}>輪郭</button>
                  <button className={tool === "curve" ? "active" : ""} onClick={() => { setTool("curve"); setWorkspaceView("edit"); }}>曲面格子</button>
                </div>
                <p className="tool-help">
                  {tool === "corners" && "4つの点を紙の角へ合わせます。"}
                  {tool === "outline" && "辺の点を動かし、湾曲した紙端へ合わせます。"}
                  {tool === "curve" && "内部の点を、補正後に等間隔になる位置へ合わせます。"}
                </p>
                <div className="text-actions">
                  <button onClick={resetCurve}>曲面だけリセット</button>
                  <button onClick={resetAll}>最初に戻す</button>
                </div>
              </section>

              <section className="panel-section">
                <div className="section-heading"><span>3</span><div><h2>仕上がり</h2><p>紙面端でぴったり切り抜きます</p></div></div>
                <label className="field-label" htmlFor="aspect">縦横比</label>
                <select id="aspect" value={aspectPreset} onChange={(event) => setAspectPreset(event.target.value as AspectPreset)}>
                  <option value="auto">自動（紙面から推定）</option>
                  <option value="paper">A判・B判（1:√2）</option>
                  <option value="3:2">3:2</option>
                  <option value="4:3">4:3</option>
                  <option value="1:1">1:1</option>
                  <option value="custom">自由比率</option>
                </select>
                {aspectPreset === "custom" && (
                  <div className="ratio-fields">
                    <input aria-label="比率の幅" type="number" min="1" value={customAspectWidth} onChange={(event) => setCustomAspectWidth(Math.max(1, Number(event.target.value)))} />
                    <span>:</span>
                    <input aria-label="比率の高さ" type="number" min="1" value={customAspectHeight} onChange={(event) => setCustomAspectHeight(Math.max(1, Number(event.target.value)))} />
                  </div>
                )}
                <div className="adjustment-grid">
                  <label>明るさ <output>{adjustments.brightness}</output><input type="range" min="-30" max="30" value={adjustments.brightness} onChange={(event) => setAdjustments((value) => ({ ...value, brightness: Number(event.target.value) }))} /></label>
                  <label>コントラスト <output>{adjustments.contrast}</output><input type="range" min="-30" max="40" value={adjustments.contrast} onChange={(event) => setAdjustments((value) => ({ ...value, contrast: Number(event.target.value) }))} /></label>
                  <label>彩度 <output>{adjustments.saturation}</output><input type="range" min="-100" max="40" value={adjustments.saturation} onChange={(event) => setAdjustments((value) => ({ ...value, saturation: Number(event.target.value) }))} /></label>
                  <label className="check-row"><input type="checkbox" checked={adjustments.grayscale} onChange={(event) => setAdjustments((value) => ({ ...value, grayscale: event.target.checked }))} />グレースケール</label>
                </div>
              </section>
            </div>

            <section className="export-panel">
              <div className="format-switch" role="group" aria-label="保存形式">
                {(["jpg", "png", "pdf"] as const).map((format) => (
                  <button key={format} className={exportFormat === format ? "active" : ""} onClick={() => setExportFormat(format)}>{format.toUpperCase()}</button>
                ))}
              </div>
              <button
                className="primary-button export-button"
                disabled={validation?.valid !== true || outputSize === null || exportProgress !== null}
                onClick={() => void exportImage()}
              >
                {exportProgress === null ? `${exportFormat.toUpperCase()}で保存` : `書き出し中 ${Math.round(exportProgress * 100)}%`}
              </button>
              {exportProgress !== null && exportProgress < 1 && (
                <button className="cancel-button" onClick={() => exportAbortRef.current?.abort()}>キャンセル</button>
              )}
              <p>画面に表示した処理解像度を使って、この端末内で生成します。</p>
            </section>
          </aside>
        </main>
      )}

      {notice !== null && (
        <div className="toast" role="status">
          <span>{notice}</span><button aria-label="閉じる" onClick={() => setNotice(null)}>×</button>
        </div>
      )}
      {loadStatus !== null && (
        <div className="blocking-loader" role="status"><div><span />{loadStatus}</div></div>
      )}
    </div>
  );
}

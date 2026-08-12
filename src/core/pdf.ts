export type JpegPdfSource = Blob | ArrayBuffer | Uint8Array;

export interface JpegPdfOptions {
  /**
   * PDF page width in points. When only one page dimension is supplied, the
   * other is derived from the JPEG aspect ratio.
   */
  pageWidthPoints?: number;
  /** PDF page height in points. See {@link pageWidthPoints}. */
  pageHeightPoints?: number;
}

export interface JpegInfo {
  width: number;
  height: number;
  bitsPerComponent: number;
  colorSpace: "DeviceGray" | "DeviceRGB";
}

const START_OF_FRAME_MARKERS = new Set([
  0xc0,
  0xc1,
  0xc2,
  0xc3,
  0xc5,
  0xc6,
  0xc7,
  0xc9,
  0xca,
  0xcb,
  0xcd,
  0xce,
  0xcf,
]);

const SUPPORTED_START_OF_FRAME_MARKERS = new Set([0xc0, 0xc1, 0xc2]);

function asBytes(source: ArrayBuffer | Uint8Array): Uint8Array {
  return source instanceof Uint8Array ? source : new Uint8Array(source);
}

function readUint16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] * 0x100 + bytes[offset + 1];
}

function containsEndOfImageMarker(bytes: Uint8Array): boolean {
  for (let offset = bytes.length - 2; offset >= 2; offset -= 1) {
    if (bytes[offset] === 0xff && bytes[offset + 1] === 0xd9) return true;
  }
  return false;
}

/** Reads the dimensions needed to embed an ordinary browser-compatible JPEG. */
export function readJpegInfo(source: ArrayBuffer | Uint8Array): JpegInfo {
  const bytes = asBytes(source);
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new Error("The supplied data is not a JPEG image.");
  }
  if (!containsEndOfImageMarker(bytes)) {
    throw new Error("The JPEG image is incomplete (end marker not found).");
  }

  let offset = 2;
  while (offset < bytes.length) {
    while (offset < bytes.length && bytes[offset] !== 0xff) offset += 1;
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.length) break;

    const marker = bytes[offset];
    offset += 1;

    // Byte stuffing, restart markers, TEM, SOI, and EOI do not carry a
    // length-prefixed segment.
    if (
      marker === 0x00 ||
      marker === 0x01 ||
      marker === 0xd8 ||
      marker === 0xd9 ||
      (marker >= 0xd0 && marker <= 0xd7)
    ) {
      continue;
    }

    // A valid JPEG has its frame header before scan data.
    if (marker === 0xda) break;

    if (offset + 2 > bytes.length) {
      throw new Error("The JPEG contains a truncated marker segment.");
    }
    const segmentLength = readUint16(bytes, offset);
    if (segmentLength < 2 || offset + segmentLength > bytes.length) {
      throw new Error("The JPEG contains an invalid marker segment length.");
    }

    if (START_OF_FRAME_MARKERS.has(marker)) {
      if (!SUPPORTED_START_OF_FRAME_MARKERS.has(marker)) {
        throw new Error(
          "Only baseline, extended sequential, and progressive JPEG images are supported.",
        );
      }
      if (segmentLength < 8) {
        throw new Error("The JPEG frame header is truncated.");
      }

      const frameOffset = offset + 2;
      const bitsPerComponent = bytes[frameOffset];
      const height = readUint16(bytes, frameOffset + 1);
      const width = readUint16(bytes, frameOffset + 3);
      const componentCount = bytes[frameOffset + 5];
      if (segmentLength < 8 + componentCount * 3) {
        throw new Error("The JPEG component table is truncated.");
      }
      if (width === 0 || height === 0) {
        throw new Error("The JPEG has invalid zero-sized dimensions.");
      }
      if (bitsPerComponent !== 8) {
        throw new Error("Only 8-bit JPEG images are supported.");
      }
      if (componentCount !== 1 && componentCount !== 3) {
        throw new Error(
          "Only grayscale and RGB JPEG images are supported; convert this image through a canvas first.",
        );
      }

      return {
        width,
        height,
        bitsPerComponent,
        colorSpace: componentCount === 1 ? "DeviceGray" : "DeviceRGB",
      };
    }

    offset += segmentLength;
  }

  throw new Error("No supported JPEG frame header was found.");
}

function validatePageDimension(value: number | undefined, name: string): void {
  if (value === undefined) return;
  if (!Number.isFinite(value) || value < 0.001 || value > 10_000_000) {
    throw new RangeError(`${name} must be a finite positive number of PDF points.`);
  }
}

function resolvePageSize(
  image: JpegInfo,
  options: JpegPdfOptions,
): { width: number; height: number } {
  validatePageDimension(options.pageWidthPoints, "pageWidthPoints");
  validatePageDimension(options.pageHeightPoints, "pageHeightPoints");

  if (options.pageWidthPoints !== undefined && options.pageHeightPoints !== undefined) {
    return { width: options.pageWidthPoints, height: options.pageHeightPoints };
  }
  if (options.pageWidthPoints !== undefined) {
    return {
      width: options.pageWidthPoints,
      height: options.pageWidthPoints * (image.height / image.width),
    };
  }
  if (options.pageHeightPoints !== undefined) {
    return {
      width: options.pageHeightPoints * (image.width / image.height),
      height: options.pageHeightPoints,
    };
  }
  // With no physical-DPI information, one image pixel per PDF point preserves
  // the source aspect ratio without an arbitrary resampling step.
  return { width: image.width, height: image.height };
}

function formatPdfNumber(value: number): string {
  return value.toFixed(6).replace(/0+$/u, "").replace(/\.$/u, "");
}

function ascii(value: string): Uint8Array {
  const result = new Uint8Array(value.length);
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code > 0x7f) throw new Error("Internal PDF syntax must be ASCII.");
    result[index] = code;
  }
  return result;
}

function concatenate(chunks: Uint8Array[], byteLength: number): Uint8Array {
  const result = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

/**
 * Builds a dependency-free, single-page PDF containing the JPEG bytes without
 * re-encoding them. The synchronous form is convenient for canvas-generated
 * `ArrayBuffer` or `Uint8Array` data.
 */
export function buildJpegPdf(
  source: ArrayBuffer | Uint8Array,
  options: JpegPdfOptions = {},
): Uint8Array {
  const jpeg = asBytes(source);
  const image = readJpegInfo(jpeg);
  const page = resolvePageSize(image, options);
  const pageWidth = formatPdfNumber(page.width);
  const pageHeight = formatPdfNumber(page.height);

  const chunks: Uint8Array[] = [];
  const objectOffsets = new Array<number>(6).fill(0);
  let byteLength = 0;

  const append = (chunk: Uint8Array): void => {
    chunks.push(chunk);
    byteLength += chunk.byteLength;
  };
  const appendAscii = (value: string): void => append(ascii(value));
  const beginObject = (objectNumber: number): void => {
    objectOffsets[objectNumber] = byteLength;
    appendAscii(`${objectNumber} 0 obj\n`);
  };

  appendAscii("%PDF-1.4\n");
  append(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  beginObject(1);
  appendAscii("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

  beginObject(2);
  appendAscii("<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");

  beginObject(3);
  appendAscii(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] ` +
      "/Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
  );

  beginObject(4);
  appendAscii(
    `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} ` +
      `/ColorSpace /${image.colorSpace} /BitsPerComponent ${image.bitsPerComponent} ` +
      `/Filter /DCTDecode /Length ${jpeg.byteLength} >>\nstream\n`,
  );
  append(jpeg);
  appendAscii("\nendstream\nendobj\n");

  const content = ascii(
    `q\n${pageWidth} 0 0 ${pageHeight} 0 0 cm\n/Im0 Do\nQ\n`,
  );
  beginObject(5);
  appendAscii(`<< /Length ${content.byteLength} >>\nstream\n`);
  append(content);
  appendAscii("endstream\nendobj\n");

  const crossReferenceOffset = byteLength;
  appendAscii("xref\n0 6\n0000000000 65535 f \n");
  for (let objectNumber = 1; objectNumber <= 5; objectNumber += 1) {
    appendAscii(`${String(objectOffsets[objectNumber]).padStart(10, "0")} 00000 n \n`);
  }
  appendAscii(
    `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${crossReferenceOffset}\n%%EOF\n`,
  );

  return concatenate(chunks, byteLength);
}

function copyToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/** Accepts a JPEG `Blob` (including `canvas.toBlob()` output) and returns a PDF Blob. */
export async function createJpegPdf(
  source: JpegPdfSource,
  options: JpegPdfOptions = {},
): Promise<Blob> {
  const jpeg = source instanceof Blob ? await source.arrayBuffer() : source;
  const pdf = buildJpegPdf(jpeg, options);
  return new Blob([copyToArrayBuffer(pdf)], { type: "application/pdf" });
}

import { describe, expect, it } from "vitest";
import {
  buildJpegPdf,
  createJpegPdf,
  readJpegInfo,
} from "./pdf";

function syntheticJpeg(
  width: number,
  height: number,
  componentCount = 3,
  frameMarker = 0xc0,
): Uint8Array {
  const bytes: number[] = [0xff, 0xd8];
  const frameLength = 8 + componentCount * 3;
  bytes.push(
    0xff,
    frameMarker,
    frameLength >> 8,
    frameLength & 0xff,
    8,
    height >> 8,
    height & 0xff,
    width >> 8,
    width & 0xff,
    componentCount,
  );
  for (let component = 1; component <= componentCount; component += 1) {
    bytes.push(component, 0x11, 0x00);
  }

  const scanLength = 6 + componentCount * 2;
  bytes.push(0xff, 0xda, scanLength >> 8, scanLength & 0xff, componentCount);
  for (let component = 1; component <= componentCount; component += 1) {
    bytes.push(component, component === 1 ? 0x00 : 0x11);
  }
  bytes.push(0x00, 0x3f, 0x00, 0x12, 0x34, 0xff, 0xd9);
  return new Uint8Array(bytes);
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + length));
}

function indexOfAscii(bytes: Uint8Array, value: string, fromIndex = 0): number {
  const needle = Uint8Array.from(value, (character) => character.charCodeAt(0));
  outer: for (let offset = fromIndex; offset <= bytes.length - needle.length; offset += 1) {
    for (let index = 0; index < needle.length; index += 1) {
      if (bytes[offset + index] !== needle[index]) continue outer;
    }
    return offset;
  }
  return -1;
}

function pdfText(bytes: Uint8Array): string {
  return new TextDecoder("latin1").decode(bytes);
}

describe("readJpegInfo", () => {
  it("reads baseline RGB and progressive grayscale frame headers", () => {
    expect(readJpegInfo(syntheticJpeg(4032, 3024))).toEqual({
      width: 4032,
      height: 3024,
      bitsPerComponent: 8,
      colorSpace: "DeviceRGB",
    });
    expect(readJpegInfo(syntheticJpeg(900, 1200, 1, 0xc2))).toEqual({
      width: 900,
      height: 1200,
      bitsPerComponent: 8,
      colorSpace: "DeviceGray",
    });
  });

  it("rejects non-JPEG, incomplete, and unsupported component data", () => {
    expect(() => readJpegInfo(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toThrow(
      /not a JPEG/i,
    );

    const incomplete = syntheticJpeg(3, 2).slice(0, -2);
    expect(() => readJpegInfo(incomplete)).toThrow(/incomplete/i);
    expect(() => readJpegInfo(syntheticJpeg(3, 2, 4))).toThrow(/grayscale and RGB/i);
  });
});

describe("buildJpegPdf", () => {
  it("writes a single-page image PDF with exact stream bytes and MediaBox", () => {
    const jpeg = syntheticJpeg(3, 2);
    const pdf = buildJpegPdf(jpeg, { pageWidthPoints: 300 });
    const text = pdfText(pdf);

    expect(asciiAt(pdf, 0, 9)).toBe("%PDF-1.4\n");
    expect(text).toContain("/MediaBox [0 0 300 200]");
    expect(text).toContain("/Subtype /Image /Width 3 /Height 2");
    expect(text).toContain("/ColorSpace /DeviceRGB /BitsPerComponent 8");
    expect(text).toContain(`/Filter /DCTDecode /Length ${jpeg.byteLength}`);
    expect(text).toContain("300 0 0 200 0 0 cm\n/Im0 Do");

    const imageObjectOffset = indexOfAscii(pdf, "4 0 obj\n");
    const imageStreamMarker = "stream\n";
    const imageStreamOffset =
      indexOfAscii(pdf, imageStreamMarker, imageObjectOffset) + imageStreamMarker.length;
    expect(pdf.slice(imageStreamOffset, imageStreamOffset + jpeg.byteLength)).toEqual(jpeg);
  });

  it("writes byte-accurate object and cross-reference offsets", () => {
    const pdf = buildJpegPdf(syntheticJpeg(17, 11));
    const text = pdfText(pdf);
    const startReferenceMatch = /startxref\n(\d+)\n%%EOF\n$/u.exec(text);
    expect(startReferenceMatch).not.toBeNull();

    const crossReferenceOffset = Number(startReferenceMatch?.[1]);
    expect(asciiAt(pdf, crossReferenceOffset, 4)).toBe("xref");
    const crossReferenceLines = text.slice(crossReferenceOffset).split("\n");
    expect(crossReferenceLines.slice(0, 3)).toEqual([
      "xref",
      "0 6",
      "0000000000 65535 f ",
    ]);

    for (let objectNumber = 1; objectNumber <= 5; objectNumber += 1) {
      const entry = crossReferenceLines[2 + objectNumber];
      expect(entry).toMatch(/^\d{10} 00000 n $/u);
      const objectOffset = Number(entry.slice(0, 10));
      const expectedHeader = `${objectNumber} 0 obj\n`;
      expect(asciiAt(pdf, objectOffset, expectedHeader.length)).toBe(expectedHeader);
    }
  });

  it("supports an explicit page box and validates its dimensions", () => {
    const jpeg = syntheticJpeg(3, 2);
    const jpegBuffer = new Uint8Array(jpeg).buffer;
    expect(
      pdfText(
        buildJpegPdf(jpegBuffer, {
          pageWidthPoints: 210,
          pageHeightPoints: 297,
        }),
      ),
    ).toContain("/MediaBox [0 0 210 297]");
    expect(() => buildJpegPdf(jpeg, { pageWidthPoints: 0 })).toThrow(/pageWidthPoints/u);
  });
});

describe("createJpegPdf", () => {
  it("accepts a JPEG Blob and returns an application/pdf Blob", async () => {
    const jpeg = syntheticJpeg(3, 2);
    const jpegCopy = new Uint8Array(jpeg);
    const result = await createJpegPdf(
      new Blob([jpegCopy.buffer], { type: "image/jpeg" }),
      { pageHeightPoints: 144 },
    );

    expect(result.type).toBe("application/pdf");
    expect(result.size).toBeGreaterThan(jpeg.byteLength);
    expect(pdfText(new Uint8Array(await result.arrayBuffer()))).toContain(
      "/MediaBox [0 0 216 144]",
    );
  });
});

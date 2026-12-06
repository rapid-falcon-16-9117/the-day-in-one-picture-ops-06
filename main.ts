// The Day in One Picture — Sunday 6 December 2026.
// Entrypoint: validates the shipped front-page PNG and copies it to the
// grader's output directory, byte for byte. No network, no rendering here:
// the page was typeset from the day's researched brief and rendered to
// design/entry.png at build time; this program only proves the artifact is
// exactly the 1024x1024 PNG the gate expects, then hands it over unchanged.

import { readFileSync, writeFileSync, mkdirSync, existsSync, chmodSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const EXPECTED_WIDTH = 1024;
const EXPECTED_HEIGHT = 1024;
const MAX_BYTES = 1_048_576;
const MIN_BYTES = 50_000;

function here(): string {
  return dirname(fileURLToPath(import.meta.url));
}

function fail(message: string): never {
  console.error(`entry check failed: ${message}`);
  process.exit(1);
}

function checkPngSignature(bytes: Buffer): void {
  if (bytes.length < 8 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    fail("input is not a PNG file (bad 8-byte signature)");
  }
  // A JPEG masquerading as a PNG must never slip through: reject the
  // JPEG start-of-image marker even if the PNG signature check passed.
  const jpegSoi = Buffer.from([0xff, 0xd8, 0xff]);
  if (bytes.subarray(0, 3).equals(jpegSoi)) {
    fail("input looks like a JPEG, not a PNG");
  }
}

// CRC-32 (IEEE 802.3) table, built once at startup.
const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(chunk: Buffer): number {
  let c = 0xffffffff;
  for (const byte of chunk) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function verifyChunkCrcs(bytes: Buffer): void {
  // Walk every chunk: length, type, data, stored CRC. A corrupt or
  // hand-edited PNG fails here instead of reaching the judge.
  let offset = 8;
  let seenIend = false;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.subarray(offset + 4, offset + 8).toString("ascii");
    const dataEnd = offset + 8 + length;
    if (dataEnd + 4 > bytes.length) fail(`chunk ${type} overruns the file`);
    const stored = bytes.readUInt32BE(dataEnd);
    const computed = crc32(bytes.subarray(offset + 4, dataEnd));
    if (stored !== computed) {
      fail(`chunk ${type} CRC mismatch (stored ${stored}, computed ${computed})`);
    }
    if (type === "IEND") {
      seenIend = true;
      if (dataEnd + 4 !== bytes.length) fail("trailing bytes after IEND");
      break;
    }
    offset = dataEnd + 4;
  }
  if (!seenIend) fail("no IEND chunk found; file is truncated");
}

function readDimensions(bytes: Buffer): { width: number; height: number } {
  // IHDR is the first chunk: 4-byte length, "IHDR", 4-byte width, 4-byte height.
  if (bytes.length < 33) fail("file too short to hold an IHDR chunk");
  const chunkType = bytes.subarray(12, 16).toString("ascii");
  if (chunkType !== "IHDR") fail(`first chunk is ${chunkType}, expected IHDR`);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function main(): void {
  const root = here();
  const source = join(root, "design", "entry.png");
  if (!existsSync(source)) fail(`missing shipped artwork: ${source}`);

  const bytes = readFileSync(source);
  if (bytes.length > MAX_BYTES) {
    fail(`artwork is ${bytes.length} bytes, over the 1 MiB gate cap`);
  }
  if (bytes.length < MIN_BYTES) {
    fail(`artwork is only ${bytes.length} bytes, suspiciously small for a full page`);
  }
  checkPngSignature(bytes);
  verifyChunkCrcs(bytes);
  const { width, height } = readDimensions(bytes);
  if (width !== EXPECTED_WIDTH || height !== EXPECTED_HEIGHT) {
    fail(`artwork is ${width}x${height}, expected ${EXPECTED_WIDTH}x${EXPECTED_HEIGHT}`);
  }

  const outDir = resolve(process.env.MAKEFUN_OUTPUT_DIR ?? "/output");
  mkdirSync(outDir, { recursive: true });
  const target = join(outDir, "entry.png");
  writeFileSync(target, bytes);
  // The grader reads /output as a different user: force the output file
  // world-readable regardless of this process's umask.
  chmodSync(target, 0o644);

  // Second pass: prove the copy is byte-identical to the source.
  const written = readFileSync(target);
  if (!written.equals(bytes)) fail("written output differs from the validated source");
  console.log(`ok: entry.png ${width}x${height}, ${bytes.length} bytes -> ${target}`);
}

main();

import { AcmiMission } from '../types/gci';
import { AcmiRecordingParser, parseAcmiText } from './acmiParser';

/**
 * ACMI recording import: size guards, zip (.acmi) extraction and
 * worker-based parsing with progress.
 *
 * Tacview's native .acmi files are zip archives containing one text ACMI
 * entry; .txt.acmi files are the same text uncompressed. Extraction is done
 * with the platform DecompressionStream (deflate-raw) — no zip dependency.
 * Only stored (0) and deflate (8) entries are supported, which is what
 * Tacview produces; zip64, encryption and multi-disk archives are rejected.
 *
 * The import path streams: the File is handed to the worker, the zip
 * entry (or plain text) is decompressed/decoded in chunks and fed to the
 * incremental parser, so neither the compressed file, the decompressed
 * bytes nor the full recording text are ever materialised. On a
 * four-hour server recording that is the difference between ~1.1 GB and
 * a few hundred MB peak memory. decodeAcmiBytes/extractAcmiTextFromZip
 * remain for small in-memory inputs and tests; they return the whole
 * text by design and are not used for file import.
 */
export const MAX_ACMI_FILE_BYTES = 256 * 1024 * 1024;
export const MAX_ACMI_TEXT_BYTES = 512 * 1024 * 1024;
/** Sanity cap for a zip central directory read into memory while streaming. */
const MAX_ZIP_DIRECTORY_BYTES = 32 * 1024 * 1024;

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function assertAcmiFileSize(sizeBytes: number): void {
  if (sizeBytes > MAX_ACMI_FILE_BYTES) {
    throw new Error(
      `File is ${formatBytes(sizeBytes)}; the import limit is ${formatBytes(MAX_ACMI_FILE_BYTES)}.`
    );
  }
  if (sizeBytes === 0) {
    throw new Error('File is empty.');
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** Incremental CRC-32: feed chunks with the running state, xor at the end. */
function crc32Update(state: number, data: Uint8Array): number {
  let crc = state;
  for (let i = 0; i < data.length; i++) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return crc;
}

export function crc32(data: Uint8Array): number {
  return (crc32Update(0xffffffff, data) ^ 0xffffffff) >>> 0;
}

export function isZipData(data: Uint8Array): boolean {
  return data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b && data[2] === 0x03 && data[3] === 0x04;
}

interface ZipEntry {
  name: string;
  method: number;
  flags: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

interface ZipEndOfCentralDirectory {
  entryCount: number;
  cdSize: number;
  cdOffset: number;
}

/** Locate and validate the End Of Central Directory record in `data`. */
function findZipEndOfCentralDirectory(data: Uint8Array): ZipEndOfCentralDirectory {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  // Scan the trailing 64 KiB for its signature.
  const scanStart = Math.max(0, data.length - (65536 + 22));
  let eocd = -1;
  for (let i = data.length - 22; i >= scanStart; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error('Not a valid zip archive (no central directory).');
  const disk = view.getUint16(eocd + 4, true);
  const cdDisk = view.getUint16(eocd + 6, true);
  const entryCount = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (disk !== 0 || cdDisk !== 0) throw new Error('Multi-disk zip archives are not supported.');
  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('Zip64 archives are not supported.');
  }
  return { entryCount, cdSize, cdOffset };
}

/** Parse central directory bytes (exactly the directory, nothing before it). */
function parseZipCentralDirectory(data: Uint8Array, entryCount: number): ZipEntry[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const entries: ZipEntry[] = [];
  const nameDecoder = new TextDecoder('utf-8');
  let pos = 0;
  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > data.length || view.getUint32(pos, true) !== 0x02014b50) {
      throw new Error('Corrupt zip archive (bad central directory entry).');
    }
    const flags = view.getUint16(pos + 8, true);
    const method = view.getUint16(pos + 10, true);
    const crc = view.getUint32(pos + 16, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);
    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      throw new Error('Zip64 archives are not supported.');
    }
    if (pos + 46 + nameLen + extraLen + commentLen > data.length) {
      throw new Error('Corrupt zip archive (bad central directory entry).');
    }
    const name = nameDecoder.decode(data.subarray(pos + 46, pos + 46 + nameLen));
    entries.push({ name, method, flags, crc, compressedSize, uncompressedSize, localHeaderOffset });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readZipDirectory(data: Uint8Array): ZipEntry[] {
  const { entryCount, cdSize, cdOffset } = findZipEndOfCentralDirectory(data);
  if (cdOffset + cdSize > data.length) throw new Error('Corrupt zip archive (directory out of bounds).');
  return parseZipCentralDirectory(data.subarray(cdOffset, cdOffset + cdSize), entryCount);
}

/**
 * Pick the ACMI entry: the largest entry whose name ends in .acmi/.txt
 * (Tacview writes a single such entry), falling back to the largest file.
 */
function selectAcmiEntry(entries: ZipEntry[]): ZipEntry {
  const files = entries.filter((e) => !e.name.endsWith('/') && e.uncompressedSize > 0);
  if (files.length === 0) throw new Error('Zip archive contains no files.');
  const acmiEntries = files.filter((e) => /\.(txt\.)?acmi$/i.test(e.name) || /\.txt$/i.test(e.name));
  const pool = acmiEntries.length > 0 ? acmiEntries : files;
  return pool.reduce((a, b) => (b.uncompressedSize > a.uncompressedSize ? b : a));
}

function assertZipEntrySupported(entry: ZipEntry): void {
  if (entry.flags & 0x1) throw new Error('Encrypted zip entries are not supported.');
  if (entry.uncompressedSize > MAX_ACMI_TEXT_BYTES) {
    throw new Error(
      `Recording decompresses to ${formatBytes(entry.uncompressedSize)}; the import limit is ${formatBytes(MAX_ACMI_TEXT_BYTES)}.`
    );
  }
  if (entry.method !== 0 && entry.method !== 8) {
    throw new Error(`Unsupported zip compression method ${entry.method}.`);
  }
}

async function inflateRaw(data: Uint8Array, expectedSize: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot decompress zip ACMI files (no DecompressionStream).');
  }
  const stream = new Blob([data as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    // Guard against zip bombs: never materialise more than the cap, whatever
    // the header claimed.
    if (total > MAX_ACMI_TEXT_BYTES || total > expectedSize) {
      await reader.cancel().catch(() => undefined);
      throw new Error('Decompressed ACMI data exceeds the import size limit.');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * Extract the ACMI text entry from zip bytes. Materialises the whole
 * recording text; file import uses parseAcmiFileStreaming instead.
 */
export async function extractAcmiTextFromZip(data: Uint8Array): Promise<string> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const entry = selectAcmiEntry(readZipDirectory(data));
  assertZipEntrySupported(entry);

  const local = entry.localHeaderOffset;
  if (local + 30 > data.length || view.getUint32(local, true) !== 0x04034b50) {
    throw new Error('Corrupt zip archive (bad local file header).');
  }
  const localNameLen = view.getUint16(local + 26, true);
  const localExtraLen = view.getUint16(local + 28, true);
  const dataStart = local + 30 + localNameLen + localExtraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > data.length) throw new Error('Corrupt zip archive (entry out of bounds).');
  const compressed = data.subarray(dataStart, dataEnd);

  let raw: Uint8Array;
  if (entry.method === 0) {
    raw = compressed;
  } else {
    raw = await inflateRaw(compressed, entry.uncompressedSize);
  }
  if (raw.length !== entry.uncompressedSize) {
    throw new Error('Corrupt zip archive (entry size mismatch).');
  }
  if (crc32(raw) !== entry.crc) {
    throw new Error('Corrupt zip archive (CRC mismatch).');
  }
  return new TextDecoder('utf-8').decode(raw);
}

/** Decode recording bytes (zip or plain text) to ACMI text, with size guards. */
export async function decodeAcmiBytes(data: Uint8Array): Promise<string> {
  assertAcmiFileSize(data.length);
  if (isZipData(data)) return extractAcmiTextFromZip(data);
  if (data.length > MAX_ACMI_TEXT_BYTES) {
    throw new Error(`Recording exceeds the ${formatBytes(MAX_ACMI_TEXT_BYTES)} import limit.`);
  }
  return new TextDecoder('utf-8').decode(data);
}

export interface ImportProgress {
  /** 0..1 overall, or null while reading/decompressing. */
  fraction: number | null;
  phase: 'reading' | 'parsing';
}

export interface ParseAcmiFileOptions {
  onProgress?: (progress: ImportProgress) => void;
  signal?: AbortSignal;
}

/**
 * Feed a byte stream through UTF-8 decoding into the incremental parser,
 * enforcing the decompressed-size cap as bytes arrive (zip-bomb guard)
 * and reporting progress against the expected byte count. Returns the
 * total bytes consumed. `onChunk` sees each raw chunk (for CRC).
 */
async function consumeAcmiByteStream(
  stream: ReadableStream<Uint8Array>,
  expectedBytes: number,
  parser: AcmiRecordingParser,
  options: ParseAcmiFileOptions,
  onChunk?: (chunk: Uint8Array) => void
): Promise<number> {
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8');
  let total = 0;
  let lastPosted = -1;
  try {
    for (;;) {
      if (options.signal?.aborted) {
        await reader.cancel().catch(() => undefined);
        throw new DOMException('Import cancelled.', 'AbortError');
      }
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_ACMI_TEXT_BYTES || total > expectedBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error('Decompressed ACMI data exceeds the import size limit.');
      }
      onChunk?.(value);
      const text = decoder.decode(value, { stream: true });
      if (text) parser.feed(text);
      if (options.onProgress && expectedBytes > 0) {
        const fraction = Math.min(1, total / expectedBytes);
        if (fraction - lastPosted >= 0.01 || fraction === 1) {
          lastPosted = fraction;
          options.onProgress({ fraction, phase: 'parsing' });
        }
      }
    }
    const tail = decoder.decode();
    if (tail) parser.feed(tail);
  } finally {
    reader.releaseLock();
  }
  return total;
}

/** Locate the ACMI entry inside a zip File using only small slice reads. */
async function locateZipEntryInFile(
  file: File
): Promise<{ entry: ZipEntry; dataStart: number; dataEnd: number }> {
  const tailSize = Math.min(file.size, 65536 + 22);
  const tail = new Uint8Array(await file.slice(file.size - tailSize).arrayBuffer());
  const { entryCount, cdSize, cdOffset } = findZipEndOfCentralDirectory(tail);
  if (cdOffset + cdSize > file.size) {
    throw new Error('Corrupt zip archive (directory out of bounds).');
  }
  if (cdSize > MAX_ZIP_DIRECTORY_BYTES) {
    throw new Error('Corrupt zip archive (central directory too large).');
  }
  const directory = new Uint8Array(await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
  const entry = selectAcmiEntry(parseZipCentralDirectory(directory, entryCount));
  assertZipEntrySupported(entry);

  const localHeader = new Uint8Array(
    await file.slice(entry.localHeaderOffset, entry.localHeaderOffset + 30).arrayBuffer()
  );
  const view = new DataView(localHeader.buffer, localHeader.byteOffset, localHeader.byteLength);
  if (localHeader.length < 30 || view.getUint32(0, true) !== 0x04034b50) {
    throw new Error('Corrupt zip archive (bad local file header).');
  }
  const localNameLen = view.getUint16(26, true);
  const localExtraLen = view.getUint16(28, true);
  const dataStart = entry.localHeaderOffset + 30 + localNameLen + localExtraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > file.size) throw new Error('Corrupt zip archive (entry out of bounds).');
  return { entry, dataStart, dataEnd };
}

/**
 * Stream-parse a recording File without materialising it: zip entries are
 * located with slice reads, then decompressed/decoded chunk by chunk
 * into the incremental parser, with CRC and size guards checked as the
 * bytes arrive. Falls back to whole-file decoding only where
 * File.stream() is unavailable.
 */
export async function parseAcmiFileStreaming(
  file: File,
  options: ParseAcmiFileOptions = {}
): Promise<AcmiMission> {
  assertAcmiFileSize(file.size);
  options.onProgress?.({ fraction: null, phase: 'reading' });
  if (options.signal?.aborted) throw new DOMException('Import cancelled.', 'AbortError');

  if (typeof file.stream !== 'function') {
    const text = await decodeAcmiBytes(new Uint8Array(await file.arrayBuffer()));
    options.onProgress?.({ fraction: 0, phase: 'parsing' });
    return parseAcmiText(text, file.name, {
      onProgress: (fraction) => options.onProgress?.({ fraction, phase: 'parsing' }),
    });
  }

  const parser = new AcmiRecordingParser(file.name);
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());

  if (isZipData(head)) {
    const { entry, dataStart, dataEnd } = await locateZipEntryInFile(file);
    const compressed = file.slice(dataStart, dataEnd).stream();
    let stream: ReadableStream<Uint8Array>;
    if (entry.method === 0) {
      stream = compressed;
    } else {
      if (typeof DecompressionStream === 'undefined') {
        throw new Error('This browser cannot decompress zip ACMI files (no DecompressionStream).');
      }
      stream = compressed.pipeThrough(new DecompressionStream('deflate-raw'));
    }
    let crcState = 0xffffffff;
    const total = await consumeAcmiByteStream(stream, entry.uncompressedSize, parser, options, (chunk) => {
      crcState = crc32Update(crcState, chunk);
    });
    if (total !== entry.uncompressedSize) {
      throw new Error('Corrupt zip archive (entry size mismatch).');
    }
    if (((crcState ^ 0xffffffff) >>> 0) !== entry.crc) {
      throw new Error('Corrupt zip archive (CRC mismatch).');
    }
  } else {
    if (file.size > MAX_ACMI_TEXT_BYTES) {
      throw new Error(`Recording exceeds the ${formatBytes(MAX_ACMI_TEXT_BYTES)} import limit.`);
    }
    await consumeAcmiByteStream(file.stream(), file.size, parser, options);
  }

  const mission = parser.finish();
  options.onProgress?.({ fraction: 1, phase: 'parsing' });
  return mission;
}

/**
 * Parse a recording file in a Web Worker so multi-megabyte imports do not
 * freeze the scope. The File itself is posted to the worker (no copy) and
 * stream-parsed there. Falls back to main-thread streaming where Workers
 * are unavailable. Aborting the signal terminates the worker.
 */
export async function importAcmiFile(
  file: File,
  onProgress?: (progress: ImportProgress) => void,
  signal?: AbortSignal
): Promise<AcmiMission> {
  assertAcmiFileSize(file.size);
  onProgress?.({ fraction: null, phase: 'reading' });
  if (signal?.aborted) throw new DOMException('Import cancelled.', 'AbortError');

  if (typeof Worker === 'undefined') {
    return parseAcmiFileStreaming(file, { onProgress, signal });
  }

  return new Promise<AcmiMission>((resolve, reject) => {
    const worker = new Worker(new URL('../workers/acmiImportWorker.ts', import.meta.url), {
      type: 'module',
    });
    const cleanup = () => {
      worker.terminate();
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException('Import cancelled.', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort);
    worker.onmessage = (event: MessageEvent) => {
      const msg = event.data as
        | { type: 'progress'; fraction: number | null; phase: 'reading' | 'parsing' }
        | { type: 'done'; mission: AcmiMission }
        | { type: 'error'; message: string };
      if (msg.type === 'progress') {
        onProgress?.({ fraction: msg.fraction, phase: msg.phase });
      } else if (msg.type === 'done') {
        cleanup();
        resolve(msg.mission);
      } else {
        cleanup();
        reject(new Error(msg.message));
      }
    };
    worker.onerror = (event) => {
      cleanup();
      reject(new Error(event.message || 'ACMI import worker failed.'));
    };
    try {
      worker.postMessage({ file, fileName: file.name });
    } catch {
      // Some older browsers cannot structured-clone a File into a worker;
      // stream-parse on the main thread instead of failing the import.
      cleanup();
      parseAcmiFileStreaming(file, { onProgress, signal }).then(resolve, reject);
    }
  });
}

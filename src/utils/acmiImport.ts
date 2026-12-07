import { AcmiMission } from '../types/gci';
import { parseAcmiText } from './acmiParser';

/**
 * ACMI recording import: size guards, zip (.acmi) extraction and
 * worker-based parsing with progress.
 *
 * Tacview's native .acmi files are zip archives containing one text ACMI
 * entry; .txt.acmi files are the same text uncompressed. Extraction is done
 * with the platform DecompressionStream (deflate-raw) — no zip dependency.
 * Only stored (0) and deflate (8) entries are supported, which is what
 * Tacview produces; zip64, encryption and multi-disk archives are rejected.
 */
export const MAX_ACMI_FILE_BYTES = 256 * 1024 * 1024;
export const MAX_ACMI_TEXT_BYTES = 512 * 1024 * 1024;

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

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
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

function readZipDirectory(view: DataView, data: Uint8Array): ZipEntry[] {
  // End Of Central Directory record: scan the trailing 64 KiB for its signature.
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
  if (cdOffset + cdSize > data.length) throw new Error('Corrupt zip archive (directory out of bounds).');

  const entries: ZipEntry[] = [];
  let pos = cdOffset;
  const nameDecoder = new TextDecoder('utf-8');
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
    const name = nameDecoder.decode(data.subarray(pos + 46, pos + 46 + nameLen));
    entries.push({ name, method, flags, crc, compressedSize, uncompressedSize, localHeaderOffset });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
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
 * Extract the ACMI text entry from zip bytes. Picks the largest entry whose
 * name ends in .acmi/.txt (Tacview writes a single such entry), falling back
 * to the largest file entry.
 */
export async function extractAcmiTextFromZip(data: Uint8Array): Promise<string> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const entries = readZipDirectory(view, data).filter(
    (e) => !e.name.endsWith('/') && e.uncompressedSize > 0
  );
  if (entries.length === 0) throw new Error('Zip archive contains no files.');
  const acmiEntries = entries.filter((e) => /\.(txt\.)?acmi$/i.test(e.name) || /\.txt$/i.test(e.name));
  const pool = acmiEntries.length > 0 ? acmiEntries : entries;
  const entry = pool.reduce((a, b) => (b.uncompressedSize > a.uncompressedSize ? b : a));

  if (entry.flags & 0x1) throw new Error('Encrypted zip entries are not supported.');
  if (entry.uncompressedSize > MAX_ACMI_TEXT_BYTES) {
    throw new Error(
      `Recording decompresses to ${formatBytes(entry.uncompressedSize)}; the import limit is ${formatBytes(MAX_ACMI_TEXT_BYTES)}.`
    );
  }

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
  } else if (entry.method === 8) {
    raw = await inflateRaw(compressed, entry.uncompressedSize);
  } else {
    throw new Error(`Unsupported zip compression method ${entry.method}.`);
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

/**
 * Parse a recording file in a Web Worker so multi-megabyte imports do not
 * freeze the scope. Falls back to main-thread parsing where Workers are
 * unavailable. Aborting the signal terminates the worker.
 */
export async function importAcmiFile(
  file: File,
  onProgress?: (progress: ImportProgress) => void,
  signal?: AbortSignal
): Promise<AcmiMission> {
  assertAcmiFileSize(file.size);
  onProgress?.({ fraction: null, phase: 'reading' });
  const buffer = await file.arrayBuffer();
  if (signal?.aborted) throw new DOMException('Import cancelled.', 'AbortError');

  if (typeof Worker === 'undefined') {
    const text = await decodeAcmiBytes(new Uint8Array(buffer));
    onProgress?.({ fraction: 0, phase: 'parsing' });
    const mission = parseAcmiText(text, file.name, {
      onProgress: (fraction) => onProgress?.({ fraction, phase: 'parsing' }),
    });
    return mission;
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
        | { type: 'progress'; fraction: number }
        | { type: 'done'; mission: AcmiMission }
        | { type: 'error'; message: string };
      if (msg.type === 'progress') {
        onProgress?.({ fraction: msg.fraction, phase: 'parsing' });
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
    worker.postMessage({ buffer, fileName: file.name }, [buffer]);
  });
}

import { parseAcmiFileStreaming } from '../utils/acmiImport';

/**
 * ACMI import worker: stream-decompresses and parses recordings off the
 * UI thread, reporting progress. The File is posted from the main thread
 * (structured clone, no copy) and read in chunks here, so the recording
 * is never fully materialised in either thread. The parsed mission —
 * delta frames with shared track metadata — is structured-cloned back.
 */
interface WorkerScope {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent) => void) | null;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (event: MessageEvent) => {
  const { file } = event.data as { file: File; fileName: string };
  void (async () => {
    try {
      const mission = await parseAcmiFileStreaming(file, {
        onProgress: (progress) => {
          scope.postMessage({ type: 'progress', fraction: progress.fraction, phase: progress.phase });
        },
      });
      scope.postMessage({ type: 'done', mission });
    } catch (err) {
      scope.postMessage({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to parse ACMI file.',
      });
    }
  })();
};

import { parseAcmiText } from '../utils/acmiParser';
import { decodeAcmiBytes } from '../utils/acmiImport';

/**
 * ACMI import worker: decompresses (zip) and parses recordings off the UI
 * thread, reporting parse progress. The parsed mission (including its frame
 * Maps) is structured-cloned back to the main thread.
 */
interface WorkerScope {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent) => void) | null;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (event: MessageEvent) => {
  const { buffer, fileName } = event.data as { buffer: ArrayBuffer; fileName: string };
  void (async () => {
    try {
      const text = await decodeAcmiBytes(new Uint8Array(buffer));
      let lastPosted = -1;
      const mission = parseAcmiText(text, fileName, {
        onProgress: (fraction) => {
          if (fraction - lastPosted >= 0.01 || fraction === 1) {
            lastPosted = fraction;
            scope.postMessage({ type: 'progress', fraction });
          }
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

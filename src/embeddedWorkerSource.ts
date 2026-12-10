import { inflateSync } from 'fflate';

/** Unpack a shipped worker only when a caller first needs its Blob source. */
export function embeddedWorkerSource(packed: string): () => string {
  let source: string | undefined;
  return () => {
    if (source === undefined) {
      const base64 = packed.slice(packed.lastIndexOf(':') + 1);
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      source = new TextDecoder().decode(inflateSync(bytes));
    }
    return source;
  };
}

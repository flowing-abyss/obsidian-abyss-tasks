import { inflateSync } from 'fflate';

/** A worker keeps its source. A data catalog keeps its parsed value. Both unpack on first use. */
export function embeddedText<T>(packed: string, decode: (text: string) => T): () => T {
  let value: T | undefined;
  return () => {
    if (value === undefined) {
      const base64 = packed.slice(packed.lastIndexOf(':') + 1);
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      value = decode(new TextDecoder().decode(inflateSync(bytes)));
    }
    return value;
  };
}

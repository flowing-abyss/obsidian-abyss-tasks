import { inflateSync } from 'fflate';

/** A worker keeps its source. A data catalog keeps its parsed value. Both unpack on first use. */
export function embeddedText<T>(packed: string, decode: (text: string) => T): () => T {
  let value: T | undefined;
  return () => {
    if (value === undefined) {
      const binary = atob(packed.slice(packed.lastIndexOf(':') + 1));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      value = decode(new TextDecoder().decode(inflateSync(bytes)));
    }
    return value;
  };
}

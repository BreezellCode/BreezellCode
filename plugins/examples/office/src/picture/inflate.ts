import { constants, inflateRawSync } from 'node:zlib';

/** Takes the place of `pako` in the reader of TIFF: Node has the same, and quicker. A strip that ends too early gives what there is of it. */
export const inflateRaw = (b: Uint8Array): Uint8Array => inflateRawSync(b, { finishFlush: constants.Z_SYNC_FLUSH });

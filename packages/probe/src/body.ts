import type { IncomingMessage } from 'node:http';
import { pipeline, Transform, type Readable } from 'node:stream';
import zlib from 'node:zlib';
import type { BodySample } from './types';

/**
 * Reads at most maxBytes of the body, counting bytes AFTER decompression (section M1 step 6),
 * so a 1 MB gzip bomb that expands to 1 GB stops at the cap. Truncation is not a failure.
 */
export async function readBody(res: IncomingMessage, maxBytes: number): Promise<BodySample> {
  let wireBytes = 0;
  const decoder = decompressorFor(String(res.headers['content-encoding'] ?? '').toLowerCase());
  let source: Readable = res;
  if (decoder) {
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        wireBytes += chunk.length;
        done(null, chunk);
      },
    });
    pipeline(res, counter, decoder, () => {}); // errors surface through the loop below
    source = decoder;
  }

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of source as AsyncIterable<Buffer>) {
    if (!decoder) wireBytes += chunk.length;
    const room = maxBytes - size;
    if (chunk.length >= room) {
      chunks.push(chunk.subarray(0, room));
      res.destroy(); // stop downloading
      return { bytes: Buffer.concat(chunks), truncated: true, wireBytes };
    }
    chunks.push(chunk);
    size += chunk.length;
  }
  return { bytes: Buffer.concat(chunks), truncated: false, wireBytes };
}

function decompressorFor(encoding: string) {
  if (encoding === 'gzip' || encoding === 'x-gzip') return zlib.createGunzip();
  if (encoding === 'br') return zlib.createBrotliDecompress();
  if (encoding === 'deflate') return zlib.createInflate();
  return null;
}

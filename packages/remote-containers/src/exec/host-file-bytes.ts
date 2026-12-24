/**
 * @fileoverview The bytes of a file on the host an exec server reaches, read with the exec server's file system.
 */

import type {ExecServer} from 'lib-server';

/** The bytes of the file `file` on the host of `server`; it rejects when the host cannot read it. */
export async function hostFileBytes(
  server: {fs: Pick<ExecServer['fs'], 'read'>},
  file: string,
): Promise<Buffer> {
  const stream = await server.fs.read(file);
  const chunks: Buffer[] = [];
  stream.onDidReceiveMessage(data => {
    chunks.push(Buffer.from(data));
  });
  await stream.onEnd;
  return Buffer.concat(chunks);
}

import { createServer } from 'node:net';
import { ForgeError } from '@forge-foundation/core';

function tryPort(port: number, host: string): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE' || error.code === 'EACCES') resolve(undefined);
      else reject(error);
    });
    server.listen({ port, host, exclusive: true }, () => {
      const address = server.address();
      server.close(() => resolve(typeof address === 'object' && address ? address.port : undefined));
    });
  });
}

/**
 * Find a port that is free now. Another program can still take it before you bind, so
 * prefer binding port 0 yourself when you own the server.
 */
export async function findPort(preferred: number, options: { host?: string; attempts?: number } = {}): Promise<number> {
  const host = options.host ?? '127.0.0.1';
  const attempts = options.attempts ?? 20;
  for (let port = preferred; port < preferred + attempts && port <= 65_535; port++) {
    const found = await tryPort(port, host);
    if (found !== undefined) return found;
  }
  throw new ForgeError('NO_FREE_PORT', `No free port between ${preferred} and ${preferred + attempts - 1}.`, { category: 'unavailable' });
}

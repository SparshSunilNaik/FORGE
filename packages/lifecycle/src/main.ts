import { errorMessage, isForgeError, type App, type Logger } from '@forge-foundation/core';
import { SHUTDOWN_MESSAGE } from './process.ts';

export interface RunOptions {
  /** How long a graceful stop may take before the process exits anyway. */
  shutdownTimeoutMs?: number;
  logger?: Logger;
  onReady?: (app: App) => void | Promise<void>;
}

/**
 * Run an application as the main process: start it, stop it on SIGINT, SIGTERM, SIGHUP,
 * Ctrl+Break or an IPC request, and set a meaningful exit code. A second signal exits at once.
 */
export async function runMain(app: App, options: RunOptions = {}): Promise<void> {
  const logger = options.logger ?? app.logger;
  const timeout = options.shutdownTimeoutMs ?? 15_000;
  let stopping = false;

  const shutdown = (reason: string, exitCode: number) => {
    if (stopping) {
      logger.warn('Second shutdown request, exiting now', { reason });
      process.exit(exitCode || 130);
    }
    stopping = true;
    logger.info('Shutting down', { reason });
    setTimeout(() => {
      logger.error('Shutdown timed out', { timeoutMs: timeout });
      process.exit(1);
    }, timeout).unref();
    app.stop(reason).then(
      () => process.exit(exitCode),
      (error) => {
        logger.error('Shutdown finished with errors', { error });
        process.exit(1);
      },
    );
  };

  const signals: NodeJS.Signals[] = process.platform === 'win32' ? ['SIGINT', 'SIGBREAK'] : ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const signal of signals) process.on(signal, () => shutdown(signal, 0));
  if (process.send) {
    process.on('message', (message) => {
      if (message === SHUTDOWN_MESSAGE) shutdown('parent request', 0);
    });
    // The parent has gone; do not linger as an orphan.
    process.on('disconnect', () => shutdown('parent exited', 0));
  }
  process.on('uncaughtException', (error) => {
    logger.error('Uncaught exception', { error, stack: error.stack });
    shutdown('uncaught exception', 1);
  });
  process.on('unhandledRejection', (error) => {
    logger.error('Unhandled rejection', { error });
    shutdown('unhandled rejection', 1);
  });

  try {
    await app.start();
    await options.onReady?.(app);
  } catch (error) {
    if (stopping) return;
    process.stderr.write(`${app.name} could not start: ${errorMessage(error)}\n`);
    if (isForgeError(error) && error.hint) process.stderr.write(`${error.hint}\n`);
    process.exit(1);
  }
}

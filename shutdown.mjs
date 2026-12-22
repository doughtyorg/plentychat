// How a Bettercom process stops on SIGTERM: one handler runs every step that registered, in order, each within its
// time limit, then ends the process the way SIGTERM's default does (so a parent sees the signal). A step that
// fails or runs long is logged and the next one runs: the process stops either way.
//
// The steps, by order (lower first): the server stops taking work and waits for what it has (server.mjs, 10),
// background work and the database (server.mjs, 50), then the log drain sends its last lines (log-drain.mjs, 100).

const steps = [];
let installed = false;
let stopping = null;

/**
 * @param {string} name for the log line if the step fails or runs long
 * @param {() => any} step
 * @param {{ order?: number, timeoutMs?: number }} [options]
 */
export function onShutdown(name, step, { order = 50, timeoutMs = 5_000 } = {}) {
  steps.push({ name, step, order, timeoutMs, at: steps.length });
  if (!installed) {
    installed = true;
    process.once('SIGTERM', () => {
      void shutdown().finally(() => process.kill(process.pid, 'SIGTERM'));
    });
  }
}

export const shuttingDown = () => stopping !== null;

// Runs the steps once; later calls wait for the same run. Exported for tests and for a process that stops itself.
export function shutdown() {
  stopping ??= (async () => {
    for (const { name, step, timeoutMs } of [...steps].sort((a, b) => a.order - b.order || a.at - b.at)) {
      let timer;
      try {
        await Promise.race([
          Promise.resolve().then(step),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`took longer than ${timeoutMs} ms`)), timeoutMs);
            timer.unref?.();
          }),
        ]);
      } catch (error) {
        console.error(`Shutdown: ${name} ${error?.message ?? error}; stopping anyway.`);
      } finally {
        clearTimeout(timer);
      }
    }
  })();
  return stopping;
}

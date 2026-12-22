import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';

// Each run is a child process: the SIGTERM handler and the steps belong to the process.
async function run(script) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  await new Promise(resolve => child.stdout.once('data', resolve));
  child.kill('SIGTERM');
  const [code, signal] = await once(child, 'exit');
  return { code, signal, output };
}

test('SIGTERM runs the steps in order, past one that fails or runs long, then ends by the signal', async () => {
  const { signal, output } = await run(`
    import { onShutdown, shuttingDown } from './shutdown.mjs';
    onShutdown('last', () => console.log('last', shuttingDown()), { order: 100 });
    onShutdown('slow', () => new Promise(() => {}), { order: 20, timeoutMs: 50 });
    onShutdown('failing', () => { throw new Error('broke'); }, { order: 10 });
    onShutdown('first', async () => { await new Promise(resolve => setTimeout(resolve, 20)); console.log('first'); }, { order: 5 });
    onShutdown('second at the same order', () => console.log('second'), { order: 5 });
    setInterval(() => {}, 1000);
    console.log('ready');
  `);
  assert.equal(signal, 'SIGTERM');
  const lines = output.trim().split('\n');
  assert.deepEqual(lines, ['ready', 'first', 'second', 'Shutdown: failing broke; stopping anyway.',
    'Shutdown: slow took longer than 50 ms; stopping anyway.', 'last true']);
});

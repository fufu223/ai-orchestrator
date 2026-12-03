import { configHome } from '../catalog.js';
import { openStore } from '../database.js';
import { startWebServer } from './server.js';

function portFromEnv() {
  const raw = process.env.AI_ORCHESTRATOR_WEB_PORT;
  if (raw === undefined || raw.trim() === '') return 8787;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('AI_ORCHESTRATOR_WEB_PORT must be an integer between 0 and 65535.');
  return port;
}

async function main() {
  const dir = configHome();
  const db = openStore(dir);
  let server;
  try {
    server = await startWebServer(db, dir, {
      port: portFromEnv(),
      log: message => process.stderr.write(`${message}\n`)
    });
  } catch (error) {
    db.close();
    const code = (error as NodeJS.ErrnoException).code;
    process.stderr.write(code === 'EADDRINUSE'
      ? 'AI Orchestrator monitor could not start: the port is already in use. Set AI_ORCHESTRATOR_WEB_PORT to another port.\n'
      : `AI Orchestrator monitor could not start: ${(error as Error).message}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`AI Orchestrator monitor: ${server.url}\n`);
  process.stdout.write('Local task monitor and role model settings. Press Ctrl+C to stop.\n');
  let closing = false;
  const stop = async () => {
    if (closing) return;
    closing = true;
    await server.close();
    db.close();
    process.exit(0);
  };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void stop(); });
}

main().catch(error => {
  process.stderr.write(`AI Orchestrator monitor failed: ${(error as Error).message}\n`);
  process.exitCode = 1;
});

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SERVER_PATH = fileURLToPath(new URL('../src/server.js', import.meta.url));

function startServer(t, port, envOverrides = {}) {
  const child = spawn(process.execPath, [SERVER_PATH], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATABASE_PATH: ':memory:',
      EMAIL_DRIVER: 'console',
      REDDIT_SOURCE: 'fixture',
      ...envOverrides,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });

  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });

  return { child, output: () => output };
}

function waitForExit(child, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve({ code: child.exitCode, signal: child.signalCode });
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Server did not exit within ${timeoutMs}ms.`));
    }, timeoutMs);
    function cleanup() {
      clearTimeout(timer);
      child.removeListener('close', onClose);
    }
    function onClose(code, signal) {
      cleanup();
      resolve({ code, signal });
    }
    child.once('close', onClose);
  });
}

function waitForOutput(child, readOutput, pattern, timeoutMs) {
  if (pattern.test(readOutput())) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for ${pattern}; output:\n${readOutput()}`));
    }, timeoutMs);
    function cleanup() {
      clearTimeout(timer);
      child.stdout.removeListener('data', onData);
      child.stderr.removeListener('data', onData);
      child.removeListener('close', onClose);
    }
    function onData() {
      if (pattern.test(readOutput())) {
        cleanup();
        resolve();
      }
    }
    function onClose(code, signal) {
      cleanup();
      reject(
        new Error(
          `Server exited (code ${code}, signal ${signal}) before matching ${pattern}; output:\n${readOutput()}`,
        ),
      );
    }
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('close', onClose);
  });
}

async function getFreePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

test('exits with code 1 when the port is already in use', async (t) => {
  const blocker = net.createServer();
  await new Promise((resolve, reject) => {
    blocker.once('error', reject);
    blocker.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => blocker.close(resolve)));
  const { port } = blocker.address();

  const server = startServer(t, port);
  const { code, signal } = await waitForExit(server.child, 5000);

  assert.equal(signal, null);
  assert.equal(code, 1);
  assert.match(server.output(), /EADDRINUSE/);
});

test('listens and exits cleanly on SIGTERM', async (t) => {
  const port = await getFreePort();
  const server = startServer(t, port);

  await waitForOutput(
    server.child,
    server.output,
    new RegExp(`Listening on 127\\.0\\.0\\.1:${port}`),
    5000,
  );

  server.child.kill('SIGTERM');
  const { code, signal } = await waitForExit(server.child, 5000);

  assert.equal(signal, null);
  assert.equal(code, 0);
});

test('the startup banner ignores LOG_LEVEL so supervisors can detect readiness', async (t) => {
  const port = await getFreePort();
  const server = startServer(t, port, { LOG_LEVEL: 'error' });

  // The macOS menu bar app and the Windows tray poll the output for this line
  // before reporting the server healthy; suppressing it kills a healthy server.
  await waitForOutput(
    server.child,
    server.output,
    new RegExp(`Local: http://localhost:${port}`),
    5000,
  );

  server.child.kill('SIGTERM');
  const { code } = await waitForExit(server.child, 5000);
  assert.equal(code, 0);
});

test('refuses to expose the app when saved settings cannot be loaded', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'reddilert-boot-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  // A corrupt settings row makes server.js discard every saved setting, which
  // also discards the saved app password.
  const dbPath = path.join(dir, 'reddilert.db');
  const db = openDb(dbPath);
  db.setSetting('app', '{not json', 0);
  db.close();

  const port = await getFreePort();
  const server = startServer(t, port, { DATABASE_PATH: dbPath, HOST: '0.0.0.0' });

  await waitForOutput(server.child, server.output, /binding to 127\.0\.0\.1/i, 5000);
  await waitForOutput(
    server.child,
    server.output,
    new RegExp(`Listening on 127\\.0\\.0\\.1:${port}`),
    5000,
  );

  server.child.kill('SIGTERM');
  const { code } = await waitForExit(server.child, 5000);
  assert.equal(code, 0);
});

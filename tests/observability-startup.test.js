import { jest } from '@jest/globals';
import { EventEmitter, once } from 'node:events';
import { createServer, get } from 'node:http';
import { connectDB, sequelize } from '../src/infrastructure/database/index.js';
import { registerShutdown } from '../src/infrastructure/observability/shutdown.js';

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it.each([
  ['28P01', 'authentication'],
  ['ENOTFOUND', 'network'],
  ['ETIMEDOUT', 'timeout'],
  ['private-marker', 'unknown'],
])('logs database code %s only as category %s', async (code, category) => {
  const error = Object.assign(new Error('private-password'), { original: { code } });
  jest.spyOn(sequelize, 'authenticate').mockRejectedValue(error);
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});

  await expect(connectDB()).rejects.toBe(error);
  expect(log.mock.calls).toEqual([[JSON.stringify({
    event: 'database_startup_failed', phase: 'connect', category,
  })]]);
});

it('identifies database schema synchronization as a separate startup phase', async () => {
  const error = new Error('private table details');
  jest.spyOn(sequelize, 'authenticate').mockResolvedValue();
  jest.spyOn(sequelize, 'sync').mockRejectedValue(error);
  jest.spyOn(console, 'log').mockImplementation(() => {});
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});

  await expect(connectDB({ sync: true })).rejects.toBe(error);
  expect(log.mock.calls).toEqual([[JSON.stringify({
    event: 'database_startup_failed', phase: 'sync', category: 'unknown',
  })]]);
});

it('does not expose malformed database URL credentials during startup', async () => {
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'postgres://private-user:private-password@[';
  try {
    await jest.isolateModulesAsync(async () => {
      const error = await import('../src/infrastructure/database/index.js').catch((reason) => reason);
      expect(error.message).toBe('Invalid database configuration');
      expect(error).not.toHaveProperty('input');
      expect(error).not.toHaveProperty('cause');
    });
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  }
});

it('stops accepting requests and shuts down trace export on SIGTERM', async () => {
  const runtime = Object.assign(new EventEmitter(), { exit: jest.fn() });
  const sequence = [];
  const api = Object.assign(new EventEmitter(), { close: (done) => { sequence.push('api'); done(); } });
  const metrics = Object.assign(new EventEmitter(), { close: (done) => { sequence.push('metrics'); done(); } });
  const provider = { shutdown: async () => sequence.push('traces') };

  jest.useFakeTimers();
  registerShutdown([api, metrics], provider, runtime);
  runtime.emit('SIGTERM');
  await jest.advanceTimersByTimeAsync(0);

  expect(sequence).toEqual(['api', 'metrics', 'traces']);
  expect(runtime.exit.mock.calls).toEqual([[0]]);
});

it('bounds hung requests and trace export during SIGTERM', async () => {
  const runtime = Object.assign(new EventEmitter(), { exit: jest.fn() });
  let finishClose;
  const api = Object.assign(new EventEmitter(), {
    close: (done) => { finishClose = done; },
    closeAllConnections: () => finishClose(),
  });
  const provider = { shutdown: jest.fn(() => new Promise(() => {})) };
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});

  jest.useFakeTimers();
  registerShutdown([api], provider, runtime);
  runtime.emit('SIGTERM');
  await jest.advanceTimersByTimeAsync(2000);
  expect(provider.shutdown).toHaveBeenCalledTimes(1);
  expect(runtime.exit).not.toHaveBeenCalled();

  await jest.advanceTimersByTimeAsync(3000);
  expect(runtime.exit.mock.calls).toEqual([[1]]);
  expect(log.mock.calls).toEqual([
    ['API request drain did not complete; closing active connections'],
    ['API trace shutdown did not complete'],
  ]);
});

it('closes a hung request before flushing traces and reports incomplete drain on SIGTERM', async () => {
  const sequence = [];
  const requested = new EventEmitter();
  const runtime = Object.assign(new EventEmitter(), {
    exit(code) { runtime.emit('exit', code); },
  });
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  const api = createServer((_req, res) => {
    res.once('close', () => sequence.push('response closed'));
    requested.emit('started');
  });
  const provider = { shutdown: async () => sequence.push('traces flushed') };
  let client;

  try {
    registerShutdown([api], provider, runtime);
    api.listen(0, '127.0.0.1');
    await once(api, 'listening');
    const started = once(requested, 'started');
    client = get(`http://127.0.0.1:${api.address().port}/hung`);
    client.on('error', () => {}); // Shutdown intentionally destroys this request.
    await started;

    jest.useFakeTimers();
    const exited = once(runtime, 'exit');
    runtime.emit('SIGTERM');
    await jest.advanceTimersByTimeAsync(2000);

    expect(await exited).toEqual([1]);
    expect(sequence).toEqual(['response closed', 'traces flushed']);
    expect(log.mock.calls).toEqual([['API request drain did not complete; closing active connections']]);
  } finally {
    client?.destroy();
    await new Promise((resolve) => api.close(resolve));
  }
});

it('handles SIGTERM even without tracing enabled', async () => {
  const runtime = Object.assign(new EventEmitter(), { exit: jest.fn() });
  const api = Object.assign(new EventEmitter(), { close: jest.fn((done) => done()) });
  jest.useFakeTimers();

  registerShutdown([api, undefined], undefined, runtime);
  runtime.emit('SIGTERM');
  await jest.advanceTimersByTimeAsync(0);

  expect(api.close).toHaveBeenCalledTimes(1);
  expect(runtime.exit.mock.calls).toEqual([[0]]);
});

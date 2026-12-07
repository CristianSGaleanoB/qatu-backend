import { jest } from '@jest/globals';
import { once } from 'node:events';
import { createServer, get } from 'node:http';
import { Server } from 'node:net';
import express from 'express';
import request from 'supertest';
import { createHttpTelemetry } from '../src/infrastructure/observability/http.js';
import { createTraceProvider } from '../src/infrastructure/observability/tracing.js';

jest.unstable_mockModule('../src/interfaces/middlewares/auth.middleware.js', () => ({
  authenticate: (_req, res) => res.sendStatus(401),
}));

const traceId = '1234567890abcdef1234567890abcdef';
const parentSpanId = '1234567890abcdef';
const traceparent = `00-${traceId}-${parentSpanId}-01`;
const requestMarker = 'private@example.invalid';
const tokenMarker = 'private-token-marker';

let app;
let collector;
let receivedTraces;
let log;
let errorLog;
let startMetricsServer;
let traceProvider;

beforeAll(async () => {
  receivedTraces = [];
  collector = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      receivedTraces.push({ path: req.url, payload: JSON.parse(body) });
      res.setHeader('content-type', 'application/json');
      res.end('{}');
    });
  });
  await new Promise((resolve) => collector.listen(0, '127.0.0.1', resolve));
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = `http://127.0.0.1:${collector.address().port}`;
  process.env.OBSERVABILITY_TRACE_SAMPLE_RATE = '1';
  ({ default: app, startMetricsServer, traceProvider } = await import('../src/index.js'));
});

afterAll(async () => {
  delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  delete process.env.OBSERVABILITY_TRACE_SAMPLE_RATE;
  await traceProvider?.shutdown();
  if (collector) await new Promise((resolve) => collector.close(resolve));
});

beforeEach(() => {
  log = jest.spyOn(console, 'log').mockImplementation(() => {});
  errorLog = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('records route templates, counts, status codes and latency without scraping itself', async () => {
  const listen = Server.prototype.listen;
  // Observe the production option, but let the OS assign the port atomically.
  const listenSpy = jest.spyOn(Server.prototype, 'listen').mockImplementation(function (options) {
    return listen.call(this, { ...options, port: 0 });
  });
  let metricsServer;
  try {
    metricsServer = startMetricsServer('9464');
    expect(listenSpy).toHaveBeenCalledWith({ host: '0.0.0.0', port: 9464 });
    listenSpy.mockRestore();
    await once(metricsServer, 'listening');
    expect(metricsServer.address()).toMatchObject({ address: '0.0.0.0' });
    await verifyMetrics(metricsServer);
  } finally {
    listenSpy.mockRestore();
    if (metricsServer) await new Promise((resolve) => metricsServer.close(resolve));
  }
});

async function verifyMetrics(metricsServer) {
  await request(app).get('/api/products/invalid-first-id').expect(400);
  await request(app).get('/api/products/invalid-second-id').expect(400);
  await request(app).get('/missing/unknown-id').expect(404);

  const labels = 'method="GET",route="/api/products/:id",status_code="400"';
  const metrics = await request(metricsServer).get('/metrics').expect(200);
  expect(metrics.headers['content-type']).toMatch(/^text\/plain/);
  expect(metrics.text).toContain(`http_requests_total{${labels}} 2`);
  expect(metrics.text).toContain(`http_request_duration_seconds_count{${labels}} 2`);
  expect(metrics.text).toContain('http_requests_total{method="GET",route="unmatched",status_code="404"} 1');

  const secondScrape = await request(metricsServer).get('/metrics').expect(200);
  expect(secondScrape.text).toBe(metrics.text);
  expect(secondScrape.text).not.toMatch(/invalid-first-id|invalid-second-id|unknown-id/);
  await request(metricsServer).get('/').expect(404);
}

it('does not start a metrics listener without opt-in', () => {
  expect(startMetricsServer(undefined)).toBeUndefined();
  expect(startMetricsServer('')).toBeUndefined();
});

it('does not expose metrics on the API listener', async () => {
  await request(app).get('/metrics').expect(404);
});

it('preserves API responses but never logs request or response content', async () => {
  await request(app).get('/').expect(200, { name: 'QATU API', version: '1.0.0' });
  await request(app)
    .post(`/missing/${requestMarker}?token=${tokenMarker}`)
    .set('Authorization', `Bearer ${tokenMarker}`)
    .set('Content-Type', 'application/json')
    .send(`{${requestMarker}`)
    .expect(400);

  expect(errorLog).not.toHaveBeenCalled();
  const entries = log.mock.calls.map(([line]) => JSON.parse(line));
  expect(entries).toHaveLength(2);
  expect(entries[0]).toMatchObject({ event: 'http_request', method: 'GET', route: '/', status_code: 200 });
  expect(entries[1]).toMatchObject({ event: 'http_request', method: 'POST', route: 'unmatched', status_code: 400 });
  expect(entries[0].duration_ms).toBeGreaterThanOrEqual(0);
  expect(JSON.stringify(entries)).not.toMatch(/private@example\.invalid|private-token-marker|QATU API/);
});

it('keeps metrics and logs available without a trace export endpoint', async () => {
  const localApp = express();
  const telemetry = createHttpTelemetry(createTraceProvider(undefined)?.getTracer('test'));
  localApp.get('/metrics', telemetry.metrics);
  localApp.use(telemetry.observe);
  localApp.get('/', (_req, res) => res.sendStatus(200));

  await request(localApp).get('/').set('traceparent', traceparent).expect(200);
  const metrics = await request(localApp).get('/metrics').expect(200);

  expect(metrics.text).toContain('http_requests_total{method="GET",route="/",status_code="200"} 1');
  expect(JSON.parse(log.mock.calls[0][0])).not.toHaveProperty('trace_id');
});

it('exports a safe OTLP child of an unsampled W3C parent when the server samples', async () => {
  await request(app)
    .get(`/api/products/${requestMarker}?token=${tokenMarker}`)
    .set('Authorization', `Bearer ${tokenMarker}`)
    .set('baggage', `user=${requestMarker}`)
    .set('tracestate', `vendor=${requestMarker}`)
    .set('traceparent', `00-${traceId}-${parentSpanId}-00`)
    .expect(400);

  await traceProvider.forceFlush({ timeoutMillis: 5000 });
  let span;
  let exportedResource;
  for (const { path, payload } of receivedTraces) {
    expect(path).toBe('/v1/traces');
    for (const { resource, scopeSpans } of payload.resourceSpans) {
      const match = scopeSpans.flatMap(({ spans }) => spans).find((item) => item.traceId === traceId);
      if (match) {
        span = match;
        exportedResource = resource;
      }
    }
  }

  expect(span).toMatchObject({
    name: 'GET /api/products/:id',
    kind: 2,
    traceId,
    parentSpanId,
    attributes: expect.arrayContaining([{ key: 'http.route', value: { stringValue: '/api/products/:id' } }]),
  });
  expect(span.spanId).not.toBe(parentSpanId);
  expect(exportedResource.attributes).toContainEqual({ key: 'service.name', value: { stringValue: 'qatu-backend' } });
  expect(JSON.stringify(span)).not.toMatch(/private@example\.invalid|private-token-marker/);
  expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({ trace_id: traceId, span_id: span.spanId });
});

it('does not export when the server sampling rate is zero even if the caller sets the sampled flag', async () => {
  const provider = createTraceProvider(process.env.OTEL_EXPORTER_OTLP_ENDPOINT, '0');
  const telemetry = createHttpTelemetry(provider.getTracer('test'));
  const localApp = express();
  localApp.use(telemetry.observe);
  localApp.get('/', (_req, res) => res.sendStatus(200));
  const before = receivedTraces.length;
  try {
    await request(localApp).get('/').set('traceparent', traceparent).expect(200);
    await provider.forceFlush({ timeoutMillis: 5000 });
    expect(receivedTraces).toHaveLength(before);
    expect(JSON.parse(log.mock.calls[0][0])).toMatchObject({ trace_id: traceId });
  } finally {
    await provider.shutdown();
  }
});

it('observes a disconnected client exactly once in request logs and metrics', async () => {
  const localApp = express();
  const telemetry = createHttpTelemetry();
  localApp.get('/metrics', telemetry.metrics);
  localApp.use(telemetry.observe);
  let client;
  let setClosed;
  const closed = new Promise((resolve) => { setClosed = resolve; });
  localApp.get('/slow/:id', (_req, res) => {
    res.once('close', setClosed);
    client.destroy();
  });

  const server = localApp.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    client = get(`http://127.0.0.1:${server.address().port}/slow/private-id`);
    client.on('error', () => {}); // Destroying the client intentionally raises a socket error.
    await closed;

    const metrics = await request(server).get('/metrics').expect(200);
    const labels = 'method="GET",route="/slow/:id",status_code="aborted"';
    expect(log.mock.calls.map(([line]) => JSON.parse(line))).toEqual([
      expect.objectContaining({ method: 'GET', route: '/slow/:id', status_code: 'aborted' }),
    ]);
    expect(metrics.text).toContain(`http_requests_total{${labels}} 1`);
    expect(metrics.text).toContain(`http_request_duration_seconds_count{${labels}} 1`);
  } finally {
    client?.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});

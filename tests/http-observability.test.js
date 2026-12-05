import { jest } from '@jest/globals';
import { once } from 'node:events';
import { createServer } from 'node:http';
import express from 'express';
import request from 'supertest';
import { createHttpTelemetry } from '../src/infrastructure/observability/http.js';
import { createTracer } from '../src/infrastructure/observability/tracing.js';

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
  ({ default: app, startMetricsServer } = await import('../src/index.js'));
});

afterAll(async () => {
  delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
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
  const portProbe = createServer();
  portProbe.listen(0, '0.0.0.0');
  await once(portProbe, 'listening');
  const { port } = portProbe.address();
  await new Promise((resolve) => portProbe.close(resolve));

  const metricsServer = startMetricsServer(String(port));
  try {
    await once(metricsServer, 'listening');
    expect(metricsServer.address()).toMatchObject({ address: '0.0.0.0', port });
    await verifyMetrics(metricsServer);
  } finally {
    await new Promise((resolve) => metricsServer.close(resolve));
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
  const telemetry = createHttpTelemetry(createTracer(undefined));
  localApp.get('/metrics', telemetry.metrics);
  localApp.use(telemetry.observe);
  localApp.get('/', (_req, res) => res.sendStatus(200));

  await request(localApp).get('/').set('traceparent', traceparent).expect(200);
  const metrics = await request(localApp).get('/metrics').expect(200);

  expect(metrics.text).toContain('http_requests_total{method="GET",route="/",status_code="200"} 1');
  expect(JSON.parse(log.mock.calls[0][0])).not.toHaveProperty('trace_id');
});

it('exports a safe OTLP server span as a child of the incoming W3C trace', async () => {
  await request(app)
    .get(`/api/products/${requestMarker}?token=${tokenMarker}`)
    .set('Authorization', `Bearer ${tokenMarker}`)
    .set('baggage', `user=${requestMarker}`)
    .set('tracestate', `vendor=${requestMarker}`)
    .set('traceparent', traceparent)
    .expect(400);

  let span;
  let exportedResource;
  for (let attempt = 0; attempt < 80 && !span; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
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

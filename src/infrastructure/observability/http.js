import { defaultTextMapGetter, ROOT_CONTEXT, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { Counter, Histogram, Registry } from 'prom-client';

const knownMethods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'CONNECT', 'TRACE']);
const propagator = new W3CTraceContextPropagator();
const labels = ['method', 'route', 'status_code'];

export function mountObservedRouter(app, prefix, router) {
  app.use(prefix, (_req, res, next) => {
    res.locals.observedRoutePrefix = prefix;
    next();
  }, router);
}

function matchedRoute(req, res) {
  const template = req.route?.path;
  if (typeof template !== 'string') return undefined;

  const prefix = res.locals.observedRoutePrefix || '';
  return template === '/' && prefix ? prefix : prefix + template;
}

export function createHttpTelemetry(tracer) {
  const registry = new Registry();
  const requests = new Counter({
    name: 'http_requests_total',
    help: 'Total HTTP requests terminated by a response or a client disconnect.',
    labelNames: labels,
    registers: [registry],
  });
  const duration = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'HTTP request duration in seconds.',
    labelNames: labels,
    registers: [registry],
  });

  return {
    async metrics(_req, res) {
      res.set('Content-Type', registry.contentType).send(await registry.metrics());
    },

    observe(req, res, next) {
      const startedAt = process.hrtime.bigint();
      const method = knownMethods.has(req.method) ? req.method : '_OTHER';
      // Accept the W3C parent IDs, but do not propagate arbitrary baggage or tracestate.
      const span = tracer?.startSpan(method, {
        kind: SpanKind.SERVER,
        attributes: { 'http.request.method': method },
      }, propagator.extract(ROOT_CONTEXT, { traceparent: req.headers.traceparent }, defaultTextMapGetter));

      function record(finished) {
        const route = matchedRoute(req, res);
        const status = finished ? res.statusCode : 'aborted';
        const seconds = Number(process.hrtime.bigint() - startedAt) / 1e9;
        const values = { method, route: route || 'unmatched', status_code: status };
        requests.inc(values);
        duration.observe(values, seconds);

        if (span) {
          if (route) {
            span.updateName(`${method} ${route}`);
            span.setAttribute('http.route', route);
          }
          if (finished || res.headersSent) span.setAttribute('http.response.status_code', res.statusCode);
          if (!finished || res.statusCode >= 500) {
            span.setAttribute('error.type', String(status));
            span.setStatus({ code: SpanStatusCode.ERROR });
          }
          span.end();
        }

        const spanContext = span?.spanContext();
        console.log(JSON.stringify({
          event: 'http_request',
          ...values,
          duration_ms: seconds * 1e3,
          ...(spanContext && { trace_id: spanContext.traceId, span_id: spanContext.spanId }),
        }));
      }

      res.once('finish', () => record(true));
      res.once('close', () => {
        if (!res.writableFinished) record(false);
      });
      next();
    },
  };
}

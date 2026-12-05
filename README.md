# Qatu marketplace backend

This repository contains Qatu's REST API for the digital marketplace. It was imported as the Week 1 Capstone baseline from `qatu-backend` commit `f6668f69418ba6413de88f84718ce2ba0dab547f`.

## Quick start

1. Use Node.js 20 or later and an accessible PostgreSQL instance.
2. Copy `.env.template` to `.env` and supply values for the target environment.
3. Provide Firebase Admin credentials through `GOOGLE_SERVICE_ACCOUNT_JSON` or an ignored local credential file; never commit credentials.
4. Run `npm ci`, then `npm run dev`.

Use `npm test` to run the Jest/Supertest suite. `npm start` runs the API without the development watcher.

## Stack and integration points

| Area | Implementation |
| --- | --- |
| API | Node.js 20, Express 5 |
| Persistence | Sequelize and PostgreSQL |
| Authentication | Firebase Admin and JWT |
| Validation and uploads | Joi and Multer |
| Realtime messaging | MQTT |
| Validation | `npm test` |

The environment template defines `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_HOST`, `DB_PORT`, `DB_SCHEMA`, `PORT`, `NODE_ENV`, and `JWT_SECRET`. The service also accepts configuration such as `MQTT_BROKER_URL` and CORS-related values where applicable. No credential values belong in this repository.

## Observability

- **Metrics:** Set `OBSERVABILITY_METRICS_PORT=9464` to enable a separate listener for Prometheus on `0.0.0.0:9464/metrics`. The listener is off by default and `/metrics` is never served on the API port. Expose the metrics port only to the internal monitoring network; do not publish it through a NodePort, public ingress, or host port mapping. Make an API request before scraping to see `http_requests_total` and `http_request_duration_seconds`. Both use `method`, `route`, and `status_code` labels; routes are Express templates or `unmatched`, and a disconnect uses `aborted`. Scrapes are excluded.
- **Traces:** Set `OTEL_EXPORTER_OTLP_ENDPOINT` to the collector's base HTTP(S) URL, such as `http://otel-collector.observability.svc.cluster.local:4318`. The backend sends OTLP/HTTP to `/v1/traces` with service name `qatu-backend`. Without an endpoint, trace export is off. An incoming W3C `traceparent` links the backend server span to its caller; baggage and tracestate are not collected.
- **Sampling and shutdown:** `OBSERVABILITY_TRACE_SAMPLE_RATE` sets the fraction of backend requests to export, from `0` to `1`. It defaults to `1` for the lab; choose a lower production rate appropriate for traffic and collector capacity. An invalid value disables sampling. The backend preserves W3C parent IDs, but makes its own sampling decision. On SIGTERM, active requests have up to two seconds to drain. The process allows at most five seconds for the full shutdown, including trace export when enabled.
- **Logs:** Each request emits a JSON event with method, route template, status, and duration in milliseconds; spans add trace and span IDs. Request and response bodies, URLs, credentials, and arbitrary headers are excluded from HTTP telemetry.

## Migration scope

Application code, SQL/scripts, tests, upload fixtures, Docker configuration, dependency lockfile, and safe credential examples were retained. Package metadata now points to this Capstone repository.

The inherited operational GitLab pipeline was intentionally excluded: it can build images and trigger deployment in a legacy namespace. A safe validation-only pipeline belongs to the separate Week 1 CI task.

## Current limitations

- PostgreSQL, Firebase, and MQTT are external dependencies.
- The committed `uploads/` files are inherited sample assets, not runtime credentials.
- No production deployment is configured by this migration.

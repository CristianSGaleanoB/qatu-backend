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

## Migration scope

Application code, SQL/scripts, tests, upload fixtures, Docker configuration, dependency lockfile, and safe credential examples were retained. Package metadata now points to this Capstone repository.

The inherited operational GitLab pipeline was intentionally excluded: it can build images and trigger deployment in a legacy namespace. A safe validation-only pipeline belongs to the separate Week 1 CI task.

## Current limitations

- PostgreSQL, Firebase, and MQTT are external dependencies.
- The committed `uploads/` files are inherited sample assets, not runtime credentials.
- No production deployment is configured by this migration.

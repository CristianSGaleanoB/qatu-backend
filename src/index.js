import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { createServer } from 'node:http';
import path from 'path';
import { fileURLToPath } from 'url';
import { connectDB } from './infrastructure/database/index.js';
import { createHttpTelemetry, mountObservedRouter } from './infrastructure/observability/http.js';
import { createTraceProvider } from './infrastructure/observability/tracing.js';
import { registerShutdown } from './infrastructure/observability/shutdown.js';
import productRouter from './interfaces/products/product.router.js';
import storeRouter from './interfaces/stores/store.router.js';
import userRouter from './interfaces/users/user.router.js';
import sellerRequestRouter from './interfaces/seller-requests/seller-request.router.js';
import categoryRouter from './interfaces/categories/category.router.js';
import adminUserRouter from './interfaces/admin/admin-user.router.js';
import { deserializeJsonApi } from './interfaces/middlewares/jsonapi.middleware.js';
import conversationRouter from './interfaces/conversations/conversation.router.js';
import messageRouter from './interfaces/messages/message.router.js';
import christmasRouter from './interfaces/christmas/christmas.router.js';
import purchaseRouter from './interfaces/purchases/purchase.router.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();

const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const PORT = process.env.PORT || 3000;

export const traceProvider = createTraceProvider(
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
  process.env.OBSERVABILITY_TRACE_SAMPLE_RATE,
);
const telemetry = createHttpTelemetry(traceProvider?.getTracer('qatu-backend'));
app.use(telemetry.observe);
app.use(cors({ origin: CORS_ORIGIN }));
app.use(express.json());
app.use(deserializeJsonApi);

app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));

mountObservedRouter(app, '/api/products', productRouter);
mountObservedRouter(app, '/api/categories', categoryRouter);
mountObservedRouter(app, '/api/stores', storeRouter);
mountObservedRouter(app, '/api/users', userRouter);
mountObservedRouter(app, '/api/seller-requests', sellerRequestRouter);
mountObservedRouter(app, '/api/admin/users', adminUserRouter);
mountObservedRouter(app, '/api/conversations', conversationRouter);
mountObservedRouter(app, '/api/conversations', messageRouter);
mountObservedRouter(app, '/api/christmas', christmasRouter);
mountObservedRouter(app, '/api/purchases', purchaseRouter);


app.get('/', (_req, res) => {
  res.json({ name: 'QATU API', version: '1.0.0' });
});

app.use((err, _req, res, _next) => {
  const statusCode = err.statusCode || 500;
  const errorResponse = {
    errors: [
      {
        status: statusCode.toString(),
        title: err.name || 'Error',
        detail: err.message || 'Something broke!',
      },
    ],
  };
  res.status(statusCode).json(errorResponse);
});

export default app;

function createMetricsServer() {
  const metricsApp = express();
  metricsApp.disable('x-powered-by');
  metricsApp.get('/metrics', telemetry.metrics);
  return createServer(metricsApp);
}

export function startMetricsServer(portSetting) {
  if (!portSetting) return undefined;

  const port = Number(portSetting);
  if (!/^\d+$/.test(portSetting) || !Number.isInteger(port) || port < 1 || port > 65535) {
    console.warn('Metrics listener disabled: OBSERVABILITY_METRICS_PORT must be a port from 1 to 65535');
    return undefined;
  }

  const server = createMetricsServer();
  server.on('error', () => console.error('Could not start the metrics listener'));
  return server.listen({ host: '0.0.0.0', port });
}

if (process.env.NODE_ENV !== 'test') {
  (async () => {
    try {
      await connectDB({ sync: true });
    } catch {
      process.exit(1);
      return;
    }

    const apiServer = app.listen(PORT, (error) => {
      if (error) {
        console.error('Could not start the API listener');
        process.exit(1);
        return;
      }
      console.log(`API listening on http://localhost:${PORT}`);
      const metricsServer = startMetricsServer(process.env.OBSERVABILITY_METRICS_PORT);
      registerShutdown([apiServer, metricsServer], traceProvider);
    });
  })();
}

import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';

const serviceName = 'qatu-backend';

function tracesUrl(endpoint) {
  try {
    const base = new URL(endpoint);
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
      return undefined;
    }
    base.pathname = `${base.pathname.replace(/\/$/, '')}/v1/traces`;
    return base.href;
  } catch {
    return undefined;
  }
}

export function createTracer(endpoint) {
  if (!endpoint) return undefined;

  const url = tracesUrl(endpoint);
  if (!url) {
    console.warn('Tracing disabled: invalid OTEL_EXPORTER_OTLP_ENDPOINT');
    return undefined;
  }

  const exporter = new OTLPTraceExporter({ url });
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ 'service.name': serviceName }),
    spanProcessors: [new BatchSpanProcessor({ exporter })],
  });
  return provider.getTracer(serviceName);
}

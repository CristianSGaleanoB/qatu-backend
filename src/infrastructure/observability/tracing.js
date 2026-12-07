import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchSpanProcessor, SamplingDecision, TracerProvider } from '@opentelemetry/sdk-trace';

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

function serverSampler(setting) {
  let rate = setting?.trim() ? Number(setting) : 1;
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) {
    console.warn('Trace sampling disabled: OBSERVABILITY_TRACE_SAMPLE_RATE must be between 0 and 1');
    rate = 0;
  }

  return {
    shouldSample() {
      // Neither the caller's sampled flag nor a caller-chosen trace ID controls export.
      const decision = Math.random() < rate ? SamplingDecision.RECORD_AND_SAMPLED : SamplingDecision.NOT_RECORD;
      return { decision };
    },
    toString: () => `BackendRandomSampler{${rate}}`,
  };
}

export function createTraceProvider(endpoint, sampleRate) {
  if (!endpoint) return undefined;

  const url = tracesUrl(endpoint);
  if (!url) {
    console.warn('Tracing disabled: invalid OTEL_EXPORTER_OTLP_ENDPOINT');
    return undefined;
  }

  const exporter = new OTLPTraceExporter({ url });
  return new TracerProvider({
    resource: resourceFromAttributes({ 'service.name': serviceName }),
    sampler: serverSampler(sampleRate),
    spanProcessors: [new BatchSpanProcessor({ exporter })],
  });
}

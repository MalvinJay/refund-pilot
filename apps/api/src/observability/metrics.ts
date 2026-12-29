/** Low-cardinality process counters for ops dashboards and alert wiring. No PII. */

export const METRIC_NAMES = [
  'webhook.signature_rejected',
  'webhook.processed',
  'webhook.duplicate',
  'webhook.ignored',
  'refund.completed',
  'refund.failed',
  'refund.needs_attention',
  'refund.retry_scheduled',
  'notification.sent',
  'notification.unknown',
] as const;

export type MetricName = (typeof METRIC_NAMES)[number];

export class ProcessMetrics {
  private readonly counters = new Map<MetricName, number>(
    METRIC_NAMES.map((name) => [name, 0]),
  );

  increment(name: MetricName, by = 1): void {
    this.counters.set(name, (this.counters.get(name) ?? 0) + by);
  }

  snapshot(): Record<MetricName, number> {
    const out = {} as Record<MetricName, number>;
    for (const name of METRIC_NAMES) out[name] = this.counters.get(name) ?? 0;
    return out;
  }

  reset(): void {
    for (const name of METRIC_NAMES) this.counters.set(name, 0);
  }
}

/** Shared process registry; safe for single-instance demo and staging. */
export const processMetrics = new ProcessMetrics();

import { Registry, Counter, Histogram } from 'prom-client';
import http from 'http';

const register = new Registry();

// Metrics
const notificationsSent = new Counter({
  name: 'notification_service_notifications_sent_total',
  help: 'Total number of notifications successfully sent',
  labelNames: ['type'],
  registers: [register],
});

const notificationsFailed = new Counter({
  name: 'notification_service_notifications_failed_total',
  help: 'Total number of notifications that failed',
  labelNames: ['type'],
  registers: [register],
});

const notificationDuration = new Histogram({
  name: 'notification_service_notification_duration_seconds',
  help: 'Duration of notification sending in seconds',
  buckets: [0.1, 0.5, 1, 2, 5, 10],
  registers: [register],
});

const retryAttempts = new Counter({
  name: 'notification_service_retry_attempts_total',
  help: 'Total number of retry attempts',
  registers: [register],
});

export function incrementSent(type: string = 'email'): void {
  notificationsSent.inc({ type });
}

export function incrementFailed(type: string = 'email'): void {
  notificationsFailed.inc({ type });
}

export function recordNotificationDuration(seconds: number): void {
  notificationDuration.observe(seconds);
}

export function incrementRetries(): void {
  retryAttempts.inc();
}

export function setupMetrics(): void {
  const metricsPort = parseInt(process.env.METRICS_PORT || '9092');

  http.createServer(async (_req, res) => {
    res.setHeader('Content-Type', register.contentType);
    res.end(await register.metrics());
  }).listen(metricsPort, () => {
    console.log(`Metrics server listening on port ${metricsPort}`);
  });
}

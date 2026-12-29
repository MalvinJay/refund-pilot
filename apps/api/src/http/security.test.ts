import { createHmac } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { createRateLimiters } from './rate-limit.js';

const secretKey = 'sk_test_rate_limit_webhook_key_for_unit_tests';

describe('Phase 6 security hardening', () => {
  it('echoes a correlation ID on every response', async () => {
    const app = createApp({
      database: { $queryRaw: vi.fn() } as never,
      redis: { ping: vi.fn() } as never,
      rateLimiters: createRateLimiters({ enabled: false }),
    });

    const generated = await request(app).get('/api/v1/health/live').expect(200);
    expect(generated.headers['x-correlation-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );

    const echoed = await request(app)
      .get('/api/v1/health/live')
      .set('x-correlation-id', 'phase6-test-correlation-01')
      .expect(200);
    expect(echoed.headers['x-correlation-id']).toBe('phase6-test-correlation-01');
  });

  it('rate-limits the Paystack webhook surface', async () => {
    const app = createApp({
      database: { $queryRaw: vi.fn(), $transaction: vi.fn() } as never,
      redis: { ping: vi.fn() } as never,
      paystackSecretKey: secretKey,
      rateLimiters: createRateLimiters({
        webhook: { windowMs: 60_000, limit: 2 },
      }),
    });

    const payload = JSON.stringify({
      event: 'refund.processing',
      data: {
        id: 99,
        refund_reference: 'rf_rate_limit',
        amount: 100,
        currency: 'GHS',
        status: 'processing',
      },
    });
    const signature = createHmac('sha512', secretKey).update(payload).digest('hex');

    await request(app)
      .post('/api/v1/webhooks/payments/paystack')
      .set('Content-Type', 'application/json')
      .set('x-paystack-signature', signature)
      .send(payload)
      .expect(200);
    await request(app)
      .post('/api/v1/webhooks/payments/paystack')
      .set('Content-Type', 'application/json')
      .set('x-paystack-signature', signature)
      .send(payload)
      .expect(200);
    await request(app)
      .post('/api/v1/webhooks/payments/paystack')
      .set('Content-Type', 'application/json')
      .set('x-paystack-signature', signature)
      .send(payload)
      .expect(429, { code: 'rate_limit_exceeded' });
  });

  it('does not expose stack traces from unhandled errors', async () => {
    const express = (await import('express')).default;
    const { createErrorHandler } = await import('./error-handler.js');
    const isolated = express();
    isolated.use((request, _response, next) => {
      request.correlationId = 'err-correlation-1';
      next();
    });
    isolated.get('/boom', () => {
      throw new Error('secret internal detail');
    });
    isolated.use(createErrorHandler(true));

    const response = await request(isolated).get('/boom').expect(500);
    expect(response.body).toEqual({ code: 'internal_error', correlationId: 'err-correlation-1' });
    expect(JSON.stringify(response.body)).not.toContain('secret internal detail');
  });
});

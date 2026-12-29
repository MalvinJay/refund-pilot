import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { createRateLimiters } from './http/rate-limit.js';
import { EmailIntakeService } from './modules/email-intake/service.js';

const noRateLimit = { rateLimiters: createRateLimiters({ enabled: false }) };

describe('health endpoints', () => {
  it('returns live without dependency checks', async () => {
    const app = createApp({
      database: { $queryRaw: vi.fn() } as never,
      redis: { ping: vi.fn() } as never,
      ...noRateLimit,
    });

    await request(app).get('/api/v1/health/live').expect(200, { status: 'ok' });
  });

  it('returns ready when dependencies are reachable', async () => {
    const app = createApp({
      database: { $queryRaw: vi.fn().mockResolvedValue([{ '?column?': 1 }]) } as never,
      redis: { ping: vi.fn().mockResolvedValue('PONG') } as never,
      ...noRateLimit,
    });

    await request(app).get('/api/v1/health/ready').expect(200);
  });

  it('returns unavailable when a dependency fails', async () => {
    const app = createApp({
      database: { $queryRaw: vi.fn().mockRejectedValue(new Error('offline')) } as never,
      redis: { ping: vi.fn() } as never,
      ...noRateLimit,
    });

    await request(app).get('/api/v1/health/ready').expect(503, { status: 'unavailable' });
  });
});

describe('staff-protected dashboard endpoints', () => {
  it('does not expose cases when staff OIDC is not configured', async () => {
    const app = createApp({
      database: { $queryRaw: vi.fn(), supportCase: { findMany: vi.fn() } } as never,
      redis: { ping: vi.fn() } as never,
      ...noRateLimit,
    });

    await request(app)
      .get('/api/v1/cases')
      .expect(503, { code: 'staff_authentication_not_configured' });
    await request(app).get('/api/v1/auth/config').expect(200, { googleClientId: null });
  });
});

describe('Gmail intake endpoint', () => {
  const intakeService = { ingest: vi.fn() } as unknown as EmailIntakeService;
  const app = createApp({
    database: { $queryRaw: vi.fn() } as never,
    redis: { ping: vi.fn() } as never,
    ...noRateLimit,
    gmailIntake: {
      serviceKey: 'test-integration-key-with-at-least-32-chars',
      service: intakeService,
    },
  });
  const event = {
    messageId: 'gmail-message-1',
    threadId: 'gmail-thread-1',
    sender: 'customer@example.test',
    recipients: ['support@example.test'],
    subject: 'Refund request',
    bodyText: 'Please refund my order.',
    receivedAt: '2026-12-16T19:30:00.000Z',
    attachments: [],
  };

  it('rejects callers without the integration credential', async () => {
    await request(app).post('/api/v1/integrations/gmail/events').send(event).expect(401);
  });

  it('validates the normalized event before intake', async () => {
    await request(app)
      .post('/api/v1/integrations/gmail/events')
      .set('x-integration-key', 'test-integration-key-with-at-least-32-chars')
      .send({ ...event, sender: 'not-an-email' })
      .expect(400, { code: 'invalid_gmail_event' });
  });

  it('accepts a new Gmail message for asynchronous analysis', async () => {
    vi.mocked(intakeService.ingest).mockResolvedValue({
      supportCaseId: 'case-1',
      emailMessageId: 'email-1',
      duplicate: false,
    });

    await request(app)
      .post('/api/v1/integrations/gmail/events')
      .set('x-integration-key', 'test-integration-key-with-at-least-32-chars')
      .send(event)
      .expect(202, { supportCaseId: 'case-1', emailMessageId: 'email-1', duplicate: false });
  });
});

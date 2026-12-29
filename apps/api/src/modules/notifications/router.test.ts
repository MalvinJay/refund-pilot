import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createCustomerNotificationRouter } from './router.js';

describe('customer notification failure injection', () => {
  it('marks delivery UNKNOWN and refuses blind retry when Gmail send fails ambiguously', async () => {
    const existing = {
      id: 'notif-1',
      supportCaseId: 'case-1',
      idempotencyKey: 'case-1:completed',
      outcome: 'completed',
      recipient: 'customer@example.test',
      subject: 'Your refund is complete',
      body: 'body',
      status: 'UNKNOWN',
      gmailMessageId: null,
    };
    const database = {
      supportCase: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'case-1',
          status: 'COMPLETED',
          customer: { email: 'customer@example.test', displayName: 'Ada' },
          approvals: [
            {
              decision: 'APPROVED',
              refundOperation: { status: 'COMPLETED' },
            },
          ],
        }),
      },
      customerNotification: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(existing),
        create: vi.fn().mockResolvedValue({
          id: 'notif-1',
          supportCaseId: 'case-1',
          recipient: 'customer@example.test',
          subject: 'Your refund is complete',
          body: 'body',
          status: 'SENDING',
        }),
        update: vi.fn().mockResolvedValue(existing),
      },
      auditEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    const send = vi.fn().mockRejectedValue(new Error('socket hang up'));
    const authenticate = ((_request, _response, next) => {
      (_request as { staffPrincipal?: unknown }).staffPrincipal = {
        id: 'staff-1',
        email: 'agent@example.test',
        roles: ['support_agent'],
      };
      next();
    }) as express.RequestHandler;

    const app = express();
    app.use(express.json());
    app.use(createCustomerNotificationRouter(database as never, authenticate, send));

    const first = await request(app).post('/api/v1/cases/case-1/notifications').expect(502);
    expect(first.body.code).toBe('notification_outcome_unknown');
    expect(first.body.notification.status).toBe('UNKNOWN');
    expect(database.customerNotification.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'UNKNOWN',
          lastErrorCode: 'gmail_send_outcome_unknown',
        }),
      }),
    );

    const second = await request(app).post('/api/v1/cases/case-1/notifications').expect(200);
    expect(second.body.duplicate).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createStaffAuthentication } from './middleware.js';

describe('staff OIDC authentication', () => {
  it('requires a bearer token and a provisioned, verified Google identity', async () => {
    const findUnique = vi.fn().mockResolvedValue({
      id: 'staff-1',
      email: 'approver@example.test',
      roles: ['REFUND_APPROVER'],
    });
    const verifyToken = vi.fn().mockResolvedValue({
      email: 'approver@example.test',
      email_verified: true,
    });
    const app = express();
    app.get(
      '/protected',
      createStaffAuthentication({ user: { findUnique } } as never, 'staff-client', verifyToken),
      (req, res) => {
        res.json({ staff: req.staffPrincipal });
      },
    );

    await request(app).get('/protected').expect(401, { code: 'staff_authentication_required' });
    await request(app)
      .get('/protected')
      .set('Authorization', 'Bearer oidc-token')
      .expect(200, {
        staff: { id: 'staff-1', email: 'approver@example.test', roles: ['refund_approver'] },
      });
    expect(verifyToken).toHaveBeenCalledWith('oidc-token', 'staff-client');
  });

  it('rejects unverified and unprovisioned identities', async () => {
    const findUnique = vi.fn().mockResolvedValue(null);
    const verifyToken = vi
      .fn()
      .mockResolvedValue({ email: 'unknown@example.test', email_verified: true });
    const app = express();
    app.get(
      '/protected',
      createStaffAuthentication({ user: { findUnique } } as never, 'staff-client', verifyToken),
      (_req, res) => {
        res.sendStatus(204);
      },
    );

    verifyToken.mockResolvedValueOnce({ email: 'unknown@example.test', email_verified: false });
    await request(app).get('/protected').set('Authorization', 'Bearer token').expect(401, {
      code: 'staff_identity_not_verified',
    });
    await request(app).get('/protected').set('Authorization', 'Bearer token').expect(403, {
      code: 'staff_account_not_provisioned',
    });
  });
});

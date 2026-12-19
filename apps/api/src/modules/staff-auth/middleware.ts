import { OAuth2Client } from 'google-auth-library';
import type { RequestHandler } from 'express';
import type { PrismaClient } from '@refund-pilot/database';
import type { StaffRole } from '../refund-domain/authorization.js';

export type StaffPrincipal = { id: string; email: string; roles: StaffRole[] };

declare global {
  namespace Express {
    interface Request {
      staffPrincipal?: StaffPrincipal;
    }
  }
}

const googleVerifier = new OAuth2Client();

export function createStaffAuthentication(
  database: Pick<PrismaClient, 'user'>,
  audience: string,
  verifyToken: (
    token: string,
    audience: string,
  ) => Promise<{ email?: string; email_verified?: boolean }> = async (token, clientId) => {
    const ticket = await googleVerifier.verifyIdToken({ idToken: token, audience: clientId });
    return ticket.getPayload() ?? {};
  },
): RequestHandler {
  return async (request, response, next) => {
    const match = /^Bearer\s+(.+)$/i.exec(request.header('authorization') ?? '');
    if (!match) return response.status(401).json({ code: 'staff_authentication_required' });
    let identity: { email?: string; email_verified?: boolean };
    try {
      identity = await verifyToken(match[1], audience);
    } catch {
      return response.status(401).json({ code: 'invalid_staff_token' });
    }
    if (!identity.email || identity.email_verified !== true)
      return response.status(401).json({ code: 'staff_identity_not_verified' });
    try {
      const user = await database.user.findUnique({
        where: { email: identity.email.toLowerCase() },
        select: { id: true, email: true, roles: true },
      });
      if (!user) return response.status(403).json({ code: 'staff_account_not_provisioned' });
      request.staffPrincipal = {
        ...user,
        roles: user.roles.map((role) => role.toLowerCase() as StaffRole),
      };
      next();
    } catch {
      next(new Error('Staff account lookup failed.'));
    }
  };
}

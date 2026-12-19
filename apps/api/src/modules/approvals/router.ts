import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '@refund-pilot/database';
import { RefundApprovalForbiddenError } from '../refund-domain/authorization.js';
import { ApprovalConflictError, decideOnRefund, requestCaseInformation } from './service.js';

const decisionSchema = z
  .object({
    decision: z.enum(['APPROVED', 'REJECTED', 'REQUESTED_INFORMATION']),
    policyEvaluationId: z.string().min(1).max(100),
    transactionId: z.string().min(1).max(100),
    amountMinor: z.number().int().positive().safe(),
    currency: z.string().regex(/^[A-Z]{3}$/),
    expectedVersion: z.number().int().positive().safe(),
    reason: z.string().trim().max(2_000).optional(),
    confirmed: z.boolean(),
    customerIdentityVerified: z.boolean(),
  })
  .strict();

export function createApprovalRouter(
  database: PrismaClient,
  authenticateStaff: RequestHandler,
  refundExecutionEnabled = false,
): Router {
  const router = Router();
  router.post(
    '/api/v1/cases/:caseId/request-information',
    authenticateStaff,
    async (request, response, next) => {
      const parsed = z
        .object({
          request: z.string().trim().min(1).max(2_000),
          expectedVersion: z.number().int().positive().safe(),
        })
        .strict()
        .safeParse(request.body);
      if (!parsed.success)
        return response.status(400).json({ code: 'invalid_information_request' });
      if (!request.staffPrincipal)
        return response.status(401).json({ code: 'staff_authentication_required' });
      const caseId = request.params.caseId;
      if (typeof caseId !== 'string') return response.status(400).json({ code: 'invalid_case_id' });
      try {
        const result = await requestCaseInformation(
          database,
          { ...parsed.data, caseId },
          request.staffPrincipal,
        );
        response.status(201).json(result);
      } catch (error) {
        if (error instanceof RefundApprovalForbiddenError)
          return response.status(403).json({ code: 'refund_approval_forbidden' });
        if (error instanceof ApprovalConflictError) {
          const status = error.code === 'case_not_found' ? 404 : 409;
          return response.status(status).json({ code: error.code });
        }
        next(error);
      }
    },
  );
  router.post(
    '/api/v1/cases/:caseId/decision',
    authenticateStaff,
    async (request, response, next) => {
      const parsed = decisionSchema.safeParse(request.body);
      if (!parsed.success) return response.status(400).json({ code: 'invalid_approval_decision' });
      if (!request.staffPrincipal)
        return response.status(401).json({ code: 'staff_authentication_required' });
      const caseId = request.params.caseId;
      if (typeof caseId !== 'string') return response.status(400).json({ code: 'invalid_case_id' });
      if (parsed.data.decision === 'APPROVED' && !refundExecutionEnabled)
        return response.status(503).json({ code: 'refund_execution_not_ready' });
      try {
        const result = await decideOnRefund(
          database,
          { ...parsed.data, caseId },
          request.staffPrincipal,
        );
        response.status(201).json(result);
      } catch (error) {
        if (error instanceof RefundApprovalForbiddenError)
          return response.status(403).json({ code: 'refund_approval_forbidden' });
        if (error instanceof ApprovalConflictError) {
          const status = error.code === 'case_not_found' ? 404 : 409;
          return response.status(status).json({ code: error.code });
        }
        next(error);
      }
    },
  );
  return router;
}

import { z } from 'zod';
import { evaluateRefundPolicy } from './policy.js';

const rulesSchema = z.object({
  refundWindowDays: z.number().int().positive(),
  eligibleProductCodes: z.array(z.string().min(1)),
  currencyMinorUnitExponent: z.record(z.string().length(3), z.number().int().min(0).max(3)),
});

type Db = {
  customer: { findFirst(args: any): Promise<any> };
  transaction: { findFirst(args: any): Promise<any>; findMany(args: any): Promise<any[]> };
  refundPolicyVersion: { findMany(args: any): Promise<any[]> };
  $transaction<T>(callback: (tx: any) => Promise<T>): Promise<T>;
};

/** Resolves untrusted extracted candidates against owned records, then evaluates configured rules. */
export class CaseInvestigationService {
  constructor(private readonly db: Db) {}

  async investigate(input: { caseId: string; sender: string; extraction: any }): Promise<void> {
    const at = new Date();
    const sender = input.sender.trim().toLowerCase();
    const candidate = input.extraction.customerEmailCandidate?.trim().toLowerCase();
    const customer =
      !candidate || candidate === sender
        ? await this.db.customer.findFirst({
            where: { email: { equals: sender, mode: 'insensitive' } },
          })
        : null;
    const reference = input.extraction.transactionReferenceCandidate;
    const transaction =
      customer && reference
        ? await this.db.transaction.findFirst({
            where: { customerId: customer.id, providerReference: reference },
          })
        : null;
    const effectivePolicies = await this.db.refundPolicyVersion.findMany({
      where: { effectiveFrom: { lte: at } },
      orderBy: [{ effectiveFrom: 'desc' }, { version: 'desc' }],
      include: { policy: true },
    });
    const policyVersion = effectivePolicies.length === 1 ? effectivePolicies[0] : null;

    let evaluation: ReturnType<typeof evaluateRefundPolicy> | undefined;
    let currency: string | undefined;
    let amountMinor: number | undefined;
    let reasons: string[] = [];
    let evidence: Record<string, unknown> = {
      customerMatch: customer ? 'stored_customer_email_matches_sender' : 'unmatched_or_ambiguous',
      transactionMatch: transaction
        ? 'verified_customer_owned_reference'
        : 'not_found_for_verified_customer',
      transactionId: transaction?.id ?? null,
    };
    if (policyVersion && transaction) {
      const parsedRules = rulesSchema.safeParse(policyVersion.rules);
      if (parsedRules.success) {
        const exponent = parsedRules.data.currencyMinorUnitExponent[transaction.currency.trim()];
        amountMinor = parseMoney(input.extraction.requestedAmountText, exponent);
        currency = input.extraction.currencyCandidate?.toUpperCase() ?? undefined;
        const ownedTransaction = await this.db.transaction.findFirst({
          where: { id: transaction.id },
          include: {
            refundOperations: {
              where: { status: { not: 'FAILED' } },
              select: { amountMinor: true, status: true },
            },
            approvals: {
              where: {
                decision: 'APPROVED',
                invalidatedAt: null,
                expiresAt: { gt: at },
              },
              select: {
                amountMinor: true,
                refundOperation: { select: { status: true } },
              },
            },
          },
        });
        const totals = (ownedTransaction?.refundOperations ?? []).reduce(
          (
            totals: {
              refundedMinor: number;
              reservedRefundMinor: number;
              refundOperationInProgress: boolean;
            },
            row: any,
          ) => {
            if (row.status === 'COMPLETED') totals.refundedMinor += row.amountMinor;
            else {
              totals.reservedRefundMinor += row.amountMinor;
              totals.refundOperationInProgress = true;
            }
            return totals;
          },
          { refundedMinor: 0, reservedRefundMinor: 0, refundOperationInProgress: false },
        );
        for (const approval of ownedTransaction?.approvals ?? []) {
          if (!approval.refundOperation) {
            totals.reservedRefundMinor += approval.amountMinor;
            totals.refundOperationInProgress = true;
          } else if (!['COMPLETED', 'FAILED'].includes(approval.refundOperation.status)) {
            totals.refundOperationInProgress = true;
          }
        }
        const { refundedMinor, reservedRefundMinor, refundOperationInProgress } = totals;
        evaluation = evaluateRefundPolicy(
          { version: String(policyVersion.version), ...parsedRules.data },
          {
            exists: true,
            status: transaction.status.toLowerCase(),
            amountMinor: transaction.amountMinor,
            refundedMinor,
            reservedRefundMinor,
            refundOperationInProgress,
            currency: transaction.currency.trim(),
            purchasedAt: transaction.purchasedAt,
            productCode: transaction.productCode ?? undefined,
          },
          { requestedAmountMinor: amountMinor, currency, evaluatedAt: at },
        );
        reasons = evaluation.reasonCodes;
        evidence = {
          ...evidence,
          verifiedCustomerId: customer?.id,
          verifiedTransactionReference: transaction.providerReference,
          transactionStatus: transaction.status,
          transactionAmountMinor: transaction.amountMinor,
          refundedMinor,
          reservedRefundMinor,
          refundOperationInProgress,
          productCode: transaction.productCode,
          policyVersion: policyVersion.version,
        };
      } else reasons = ['invalid_policy_configuration'];
    } else
      reasons = [
        !customer
          ? 'customer_not_verified'
          : !transaction
            ? 'transaction_not_found'
            : effectivePolicies.length > 1
              ? 'ambiguous_active_policy'
              : 'policy_not_configured',
      ];

    const outcome = evaluation?.outcome ?? 'needs_review';
    const uncertaintyFlags = Array.isArray(input.extraction.uncertaintyFlags)
      ? input.extraction.uncertaintyFlags
      : [];
    const requiresHumanReview = input.extraction.confidence < 0.8 || uncertaintyFlags.length > 0;
    const nextStatus = requiresHumanReview
      ? 'MANUAL_REVIEW'
      : outcome === 'eligible'
        ? 'PENDING_APPROVAL'
        : outcome === 'ineligible'
          ? 'INELIGIBLE'
          : 'MANUAL_REVIEW';
    const storedOutcome = outcome.toUpperCase();
    await this.db.$transaction(async (tx) => {
      if (customer)
        await tx.supportCase.update({
          where: { id: input.caseId },
          data: { customerId: customer.id },
        });
      if (policyVersion)
        await tx.policyEvaluation.create({
          data: {
            supportCaseId: input.caseId,
            policyVersionId: policyVersion.id,
            outcome: storedOutcome,
            reasonCodes: reasons,
            evaluatedAmountMinor: amountMinor ?? null,
            currency: currency ?? transaction?.currency ?? null,
            evidence: {
              ...evidence,
              ...(evaluation ? { maximumRefundableMinor: evaluation.maximumRefundableMinor } : {}),
            },
          },
        });
      await tx.supportCase.update({ where: { id: input.caseId }, data: { status: nextStatus } });
      await tx.auditEvent.create({
        data: {
          supportCaseId: input.caseId,
          action: 'case.investigation.completed',
          targetType: 'support_case',
          targetId: input.caseId,
          correlationId: `investigation:${input.caseId}`,
          metadata: {
            customerRecordMatched: Boolean(customer),
            customerOwnedTransactionMatched: Boolean(transaction),
            outcome,
            reasonCodes: reasons,
          },
        },
      });
    });
  }
}

function parseMoney(value: unknown, exponent: number | undefined): number | undefined {
  if (typeof value !== 'string' || exponent === undefined || value.length > 32) return undefined;
  const match = /^(0|[1-9]\d*)(?:\.(\d+))?$/.exec(value.trim());
  if (!match || (match[2]?.length ?? 0) > exponent) return undefined;
  const fractional = (match[2] ?? '').padEnd(exponent, '0');
  const amount = Number(match[1]) * 10 ** exponent + Number(fractional || 0);
  return Number.isSafeInteger(amount) ? amount : undefined;
}

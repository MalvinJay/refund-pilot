import { Prisma, type CaseStatus, type PrismaClient } from '@refund-pilot/database';

type HubSpotConfig = {
  pipelineId: string;
  stages: { new: string; waitingOnContact: string; waitingOnUs: string; closed: string };
};
type HubSpotCase = {
  id: string;
  subject: string;
  status: CaseStatus;
  updatedAt: Date;
  customer: { email: string } | null;
  emailAnalyses: { extraction: unknown }[];
  evaluations: { outcome: string }[];
  approvals: { decision: string; refundOperation: { status: string } | null }[];
  hubSpotSync: {
    ticketId: string | null;
    lastSyncedAt: Date | null;
    lastAttemptAt: Date | null;
  } | null;
};
type SearchResponse = { results?: { id: string }[] };

function stageFor(status: CaseStatus, config: HubSpotConfig): string {
  if (status === 'RECEIVED') return config.stages.new;
  if (status === 'NEEDS_INFORMATION') return config.stages.waitingOnContact;
  if (['COMPLETED', 'FAILED', 'REJECTED', 'INELIGIBLE'].includes(status))
    return config.stages.closed;
  return config.stages.waitingOnUs;
}

function caseSummary(supportCase: HubSpotCase): string {
  const extraction = supportCase.emailAnalyses[0]?.extraction;
  const reason =
    typeof extraction === 'object' &&
    extraction !== null &&
    'reason' in extraction &&
    typeof extraction.reason === 'string'
      ? extraction.reason.trim().slice(0, 800)
      : '';
  const approval = supportCase.approvals[0];
  const outcome = approval?.refundOperation?.status ?? approval?.decision ?? supportCase.status;
  return [
    `RefundPilot case: ${supportCase.id}`,
    `Summary: ${reason || supportCase.subject.slice(0, 300)}`,
    `Case status: ${supportCase.status}`,
    `Policy outcome: ${supportCase.evaluations[0]?.outcome ?? 'Not evaluated'}`,
    `Refund outcome: ${outcome}`,
  ].join('\n');
}

/** One-way, idempotent sync of RefundPilot case summaries and statuses into HubSpot tickets. */
export class HubSpotCaseSync {
  private syncing = false;

  constructor(
    private readonly database: PrismaClient,
    private readonly serviceKey: string,
    private readonly config: HubSpotConfig,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async syncChangedCases(
    now = new Date(),
  ): Promise<{ candidates: number; synced: number; failed: number }> {
    if (this.syncing) return { candidates: 0, synced: 0, failed: 0 };
    this.syncing = true;
    let synced = 0;
    let failed = 0;
    try {
      const candidates = await this.database.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT c."id"
        FROM "SupportCase" c
        LEFT JOIN "HubSpotCaseSync" s ON s."supportCaseId" = c."id"
        WHERE (s."supportCaseId" IS NULL OR s."lastSyncedAt" IS NULL OR c."updatedAt" > s."lastSyncedAt")
          AND (s."lastAttemptAt" IS NULL OR s."lastAttemptAt" <= ${new Date(now.getTime() - 60_000)})
        ORDER BY c."updatedAt" ASC
        LIMIT 100
      `);
      if (candidates.length === 0) return { candidates: 0, synced, failed };
      const cases = (await this.database.supportCase.findMany({
        where: { id: { in: candidates.map(({ id }) => id) } },
        orderBy: { updatedAt: 'asc' },
        include: {
          customer: { select: { email: true } },
          emailAnalyses: { orderBy: { createdAt: 'desc' }, take: 1, select: { extraction: true } },
          evaluations: { orderBy: { createdAt: 'desc' }, take: 1, select: { outcome: true } },
          approvals: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { decision: true, refundOperation: { select: { status: true } } },
          },
          hubSpotSync: { select: { ticketId: true, lastSyncedAt: true, lastAttemptAt: true } },
        },
      })) as HubSpotCase[];

      for (const supportCase of cases) {
        const sync = supportCase.hubSpotSync;
        if (sync?.lastSyncedAt && sync.lastSyncedAt >= supportCase.updatedAt) continue;
        if (sync?.lastAttemptAt && now.getTime() - sync.lastAttemptAt.getTime() < 60_000) continue;
        await this.database.hubSpotCaseSync.upsert({
          where: { supportCaseId: supportCase.id },
          create: { supportCaseId: supportCase.id, lastAttemptAt: now },
          update: { lastAttemptAt: now },
        });
        try {
          await this.syncOne(supportCase);
          await this.database.hubSpotCaseSync.update({
            where: { supportCaseId: supportCase.id },
            data: { lastSyncedAt: supportCase.updatedAt, lastErrorCode: null },
          });
          synced += 1;
        } catch (error) {
          const code =
            error instanceof HubSpotApiError
              ? `hubspot_http_${error.status}`
              : 'hubspot_sync_failed';
          await this.database.hubSpotCaseSync.update({
            where: { supportCaseId: supportCase.id },
            data: { lastErrorCode: code },
          });
          console.error('HubSpot case sync failed', { caseId: supportCase.id, code });
          failed += 1;
        }
      }
      return { candidates: cases.length, synced, failed };
    } finally {
      this.syncing = false;
    }
  }

  private async syncOne(supportCase: HubSpotCase): Promise<void> {
    const subject = `[RefundPilot ${supportCase.id}] ${supportCase.subject}`.slice(0, 250);
    const ticketId =
      supportCase.hubSpotSync?.ticketId ??
      (await this.findTicket(subject)) ??
      (await this.createTicket(subject, supportCase));
    if (supportCase.customer?.email) {
      const contactId = await this.findOrCreateContact(supportCase.customer.email);
      await this.request(
        `/crm/v4/objects/tickets/${ticketId}/associations/default/contacts/${contactId}`,
        { method: 'PUT' },
      );
    }
    await this.updateTicket(ticketId, subject, supportCase);
    await this.database.hubSpotCaseSync.update({
      where: { supportCaseId: supportCase.id },
      data: { ticketId },
    });
  }

  private async findTicket(subject: string): Promise<string | null> {
    const result = (await this.request('/crm/v3/objects/tickets/search', {
      method: 'POST',
      body: JSON.stringify({
        filterGroups: [{ filters: [{ propertyName: 'subject', operator: 'EQ', value: subject }] }],
        properties: ['subject'],
        limit: 2,
      }),
    })) as SearchResponse;
    const matches = result.results ?? [];
    if (matches.length > 1)
      throw new Error('Multiple HubSpot tickets match a RefundPilot case marker');
    return matches[0]?.id ?? null;
  }

  private async createTicket(subject: string, supportCase: HubSpotCase): Promise<string> {
    const result = (await this.request('/crm/v3/objects/tickets', {
      method: 'POST',
      body: JSON.stringify({
        properties: {
          hs_pipeline: this.config.pipelineId,
          hs_pipeline_stage: stageFor(supportCase.status, this.config),
          subject,
          content: caseSummary(supportCase),
        },
      }),
    })) as { id?: string };
    if (!result.id) throw new Error('HubSpot did not return a ticket ID');
    return result.id;
  }

  private async updateTicket(
    ticketId: string,
    subject: string,
    supportCase: HubSpotCase,
  ): Promise<void> {
    await this.request(`/crm/v3/objects/tickets/${ticketId}`, {
      method: 'PATCH',
      body: JSON.stringify({
        properties: {
          hs_pipeline: this.config.pipelineId,
          hs_pipeline_stage: stageFor(supportCase.status, this.config),
          subject,
          content: caseSummary(supportCase),
        },
      }),
    });
  }

  private async findOrCreateContact(email: string): Promise<string> {
    const normalizedEmail = email.trim().toLowerCase();
    const result = (await this.request('/crm/v3/objects/contacts/search', {
      method: 'POST',
      body: JSON.stringify({
        filterGroups: [
          { filters: [{ propertyName: 'email', operator: 'EQ', value: normalizedEmail }] },
        ],
        properties: ['email'],
        limit: 2,
      }),
    })) as SearchResponse;
    const matches = result.results ?? [];
    if (matches.length > 1) throw new Error('Multiple HubSpot contacts match a customer email');
    if (matches[0]?.id) return matches[0].id;
    const created = (await this.request('/crm/v3/objects/contacts', {
      method: 'POST',
      body: JSON.stringify({ properties: { email: normalizedEmail } }),
    })) as { id?: string };
    if (!created.id) throw new Error('HubSpot did not return a contact ID');
    return created.id;
  }

  private async request(path: string, init: RequestInit = {}): Promise<any> {
    const response = await this.fetcher(`https://api.hubapi.com${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.serviceKey}`,
        'Content-Type': 'application/json',
        ...init.headers,
      },
    });
    if (!response.ok) throw new HubSpotApiError(response.status);
    if (response.status === 204) return {};
    return response.json();
  }
}

class HubSpotApiError extends Error {
  constructor(readonly status: number) {
    super(`HubSpot API request failed with HTTP ${status}`);
    this.name = 'HubSpotApiError';
  }
}

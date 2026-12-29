import { OAuth2Client } from 'google-auth-library';
import { PrismaClient } from '@refund-pilot/database';
import { EmailIntakeService } from '../email-intake/service.js';

type GmailConfig = {
  mailboxAddress: string;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  cloudProjectId: string;
};
type GmailMessage = { id: string; threadId: string; internalDate?: string; payload?: MimePart };
class GmailApiError extends Error {
  constructor(
    readonly status: number,
    path: string,
  ) {
    super(`Gmail API request failed with HTTP ${status} for ${path.split('?')[0]}`);
    this.name = 'GmailApiError';
  }
}
type MimePart = {
  mimeType?: string;
  filename?: string;
  body?: { data?: string; size?: number; attachmentId?: string };
  headers?: Array<{ name: string; value: string }>;
  parts?: MimePart[];
};

export class DirectGmailService {
  private accessToken?: { value: string; expiresAt: number };
  constructor(
    private readonly database: PrismaClient,
    private readonly intake: EmailIntakeService,
    private readonly config: GmailConfig,
  ) {}

  async renewWatch(): Promise<void> {
    const result = await this.gmail<{ historyId: string; expiration: string }>('/watch', {
      method: 'POST',
      body: JSON.stringify({
        topicName: `projects/${this.config.cloudProjectId}/topics/refundpilot-gmail`,
        labelIds: ['INBOX'],
        labelFilterBehavior: 'INCLUDE',
      }),
    });
    await this.database.gmailMailbox.upsert({
      where: { emailAddress: this.config.mailboxAddress },
      create: {
        emailAddress: this.config.mailboxAddress,
        lastHistoryId: result.historyId,
        watchExpiresAt: new Date(Number(result.expiration)),
      },
      // Keep the synchronization cursor: overwriting it at renewal could skip
      // messages received while this process was unavailable.
      update: { watchExpiresAt: new Date(Number(result.expiration)) },
    });
  }

  async synchronize(historyId: string): Promise<void> {
    const mailbox = await this.database.gmailMailbox.findUnique({
      where: { emailAddress: this.config.mailboxAddress },
    });
    if (!mailbox?.lastHistoryId) {
      await this.database.gmailMailbox.upsert({
        where: { emailAddress: this.config.mailboxAddress },
        create: { emailAddress: this.config.mailboxAddress, lastHistoryId: historyId },
        update: { lastHistoryId: historyId },
      });
      return;
    }
    const messageIds = await this.changedMessageIds(mailbox.lastHistoryId);
    let unavailableMessages = 0;
    for (const messageId of messageIds) {
      try {
        await this.intake.ingest(await this.normalizedMessage(messageId));
      } catch (error) {
        // Gmail history can outlive a message: a user or retention rule may
        // remove it before this push notification is synchronized. This is
        // terminal for that message ID, so don't pin the mailbox cursor.
        if (!(error instanceof GmailApiError) || error.status !== 404) throw error;
        unavailableMessages += 1;
      }
    }
    await this.database.gmailMailbox.update({
      where: { emailAddress: this.config.mailboxAddress },
      data: { lastHistoryId: historyId },
    });
    if (unavailableMessages > 0)
      console.warn('Gmail sync skipped messages no longer available', {
        count: unavailableMessages,
      });
  }

  async sendCustomerEmail(input: { to: string; subject: string; body: string }): Promise<string> {
    const raw = [
      `To: ${input.to}`,
      `From: ${this.config.mailboxAddress}`,
      `Subject: ${input.subject}`,
      'Content-Type: text/plain; charset=utf-8',
      'MIME-Version: 1.0',
      '',
      input.body,
    ].join('\r\n');
    const encoded = Buffer.from(raw, 'utf8').toString('base64url');
    const result = await this.gmail<{ id: string }>('/messages/send', {
      method: 'POST',
      body: JSON.stringify({ raw: encoded }),
    });
    if (!result.id) throw new Error('Gmail send response did not include a message ID');
    return result.id;
  }

  private async changedMessageIds(startHistoryId: string): Promise<string[]> {
    const ids = new Set<string>();
    let pageToken: string | undefined;
    do {
      const parameters = new URLSearchParams({ startHistoryId, historyTypes: 'messageAdded' });
      if (pageToken) parameters.set('pageToken', pageToken);
      const page = await this.gmail<{
        history?: Array<{ messagesAdded?: Array<{ message: { id: string } }> }>;
        nextPageToken?: string;
      }>(`/history?${parameters}`);
      page.history
        ?.flatMap((item) => item.messagesAdded ?? [])
        .forEach((item) => ids.add(item.message.id));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return [...ids];
  }

  private async normalizedMessage(id: string) {
    const message = await this.gmail<GmailMessage>(
      `/messages/${encodeURIComponent(id)}?format=full`,
    );
    const headers = new Map(
      message.payload?.headers?.map((header) => [header.name.toLowerCase(), header.value]),
    );
    const sender = parseAddress(headers.get('from'));
    const recipients = parseRecipients(headers.get('to'));
    if (!sender || recipients.length === 0)
      throw new Error(`Gmail message ${id} has unsupported addressing`);
    return {
      messageId: message.id,
      threadId: message.threadId,
      sender,
      recipients,
      subject: headers.get('subject')?.trim() || '(no subject)',
      bodyText: extractText(message.payload).slice(0, 100_000),
      receivedAt: new Date(Number(message.internalDate ?? Date.now())),
      attachments: extractAttachments(message.payload),
    };
  }

  private async gmail<T>(path: string, options: RequestInit = {}): Promise<T> {
    const token = await this.token();
    const response = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...options.headers,
      },
    });
    if (!response.ok) throw new GmailApiError(response.status, path);
    return response.json() as Promise<T>;
  }

  private async token(): Promise<string> {
    if (this.accessToken && this.accessToken.expiresAt > Date.now() + 60_000)
      return this.accessToken.value;
    const body = new URLSearchParams({
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      refresh_token: this.config.refreshToken,
      grant_type: 'refresh_token',
    });
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (!response.ok) throw new Error(`Google OAuth refresh failed with HTTP ${response.status}`);
    const token = (await response.json()) as { access_token: string; expires_in: number };
    this.accessToken = {
      value: token.access_token,
      expiresAt: Date.now() + token.expires_in * 1_000,
    };
    return token.access_token;
  }
}

export class PubSubAuthenticationError extends Error {
  readonly status = 401;
  readonly code = 'pubsub_authentication_failed';
  constructor() {
    super('Pub/Sub authentication failed');
    this.name = 'PubSubAuthenticationError';
  }
}

export class PubSubPayloadError extends Error {
  readonly status = 400;
  readonly code = 'invalid_pubsub_payload';
  constructor() {
    super('Invalid Pub/Sub payload');
    this.name = 'PubSubPayloadError';
  }
}

export async function verifyPubSubPush(input: {
  authorization?: string;
  audience: string;
  serviceAccountEmail: string;
}): Promise<void> {
  const token = input.authorization?.replace(/^Bearer\s+/i, '');
  if (!token) throw new PubSubAuthenticationError();
  try {
    const ticket = await new OAuth2Client().verifyIdToken({
      idToken: token,
      audience: input.audience,
    });
    if (
      ticket.getPayload()?.email !== input.serviceAccountEmail ||
      ticket.getPayload()?.email_verified !== true
    )
      throw new PubSubAuthenticationError();
  } catch (error) {
    if (error instanceof PubSubAuthenticationError) throw error;
    throw new PubSubAuthenticationError();
  }
}

function parseAddress(header: string | undefined): string | undefined {
  return header?.match(/<([^>]+)>/)?.[1]?.toLowerCase() ?? header?.trim().toLowerCase();
}
function parseRecipients(header: string | undefined): string[] {
  return (header ?? '')
    .split(',')
    .map((value) => parseAddress(value))
    .filter((value): value is string => Boolean(value));
}
function decode(value: string | undefined): string {
  return value
    ? Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
    : '';
}
function extractText(part: MimePart | undefined): string {
  if (!part) return '';
  if (part.mimeType === 'text/plain') return decode(part.body?.data);
  return (part.parts ?? []).map(extractText).filter(Boolean).join('\n');
}
function extractAttachments(
  part: MimePart | undefined,
): Array<{ filename: string; mimeType: string; sizeBytes: number }> {
  if (!part) return [];
  const current =
    part.filename && part.body?.attachmentId
      ? [
          {
            filename: part.filename,
            mimeType: part.mimeType ?? 'application/octet-stream',
            sizeBytes: part.body.size ?? 0,
          },
        ]
      : [];
  return [...current, ...(part.parts ?? []).flatMap(extractAttachments)];
}

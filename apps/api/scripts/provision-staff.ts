import { PrismaClient, UserRole } from '@refund-pilot/database';
import { config } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
config({ path: resolve(scriptDirectory, '../../../.env') });

const databaseUrl = process.env.DATABASE_URL;
if (
  process.env.NODE_ENV !== 'development' ||
  process.env.ALLOW_STAFF_PROVISIONING !== 'true' ||
  !process.env.STAFF_GOOGLE_CLIENT_ID?.trim() ||
  !databaseUrl
) {
  throw new Error(
    'Provisioning blocked: development mode, ALLOW_STAFF_PROVISIONING=true, STAFF_GOOGLE_CLIENT_ID, and DATABASE_URL are required.',
  );
}
const database = new URL(databaseUrl);
if (
  !['localhost', '127.0.0.1', '::1'].includes(database.hostname) ||
  database.pathname !== '/refundpilot'
) {
  throw new Error('Provisioning blocked: target must be the local refundpilot database.');
}

const email = process.env.STAFF_EMAIL?.trim().toLowerCase();
const displayName = process.env.STAFF_DISPLAY_NAME?.trim();
const requestedRoles = process.env.STAFF_ROLES?.split(',')
  .map((role) => role.trim())
  .filter(Boolean);
const allowedRoles = new Set<string>(Object.values(UserRole));
if (
  !email ||
  !displayName ||
  !requestedRoles?.length ||
  requestedRoles.some((role) => !allowedRoles.has(role))
) {
  throw new Error(
    'Set STAFF_EMAIL, STAFF_DISPLAY_NAME, and STAFF_ROLES to one or more valid UserRole values.',
  );
}

const prisma = new PrismaClient();
try {
  const existing = await prisma.user.findUnique({
    where: { email },
    select: { id: true, roles: true },
  });
  if (existing) {
    throw new Error(
      `Staff account already exists with roles [${existing.roles.join(', ')}]; no changes made.`,
    );
  }
  const user = await prisma.user.create({
    data: { email, displayName, roles: requestedRoles as UserRole[] },
    select: { email: true, roles: true },
  });
  console.log(`Provisioned ${user.email} with role(s): ${user.roles.join(', ')}.`);
} finally {
  await prisma.$disconnect();
}

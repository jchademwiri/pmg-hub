'use server';

import {
  getPaginatedSignInLogs,
  getPaginatedSystemAuditLogs,
  getPaginatedActiveSessions,
  type DateRangeOption,
} from '@/lib/audit-log';
import { getSessionOrRedirect, requireRole } from '@/lib/auth';

export async function fetchSignInLogsAction(params: {
  page?: number;
  pageSize?: number;
  dateRange?: DateRangeOption;
}) {
  const session = await getSessionOrRedirect();
  if (!requireRole(session, 'super_admin')) {
    throw new Error('Forbidden');
  }
  return await getPaginatedSignInLogs(params);
}

export async function fetchSystemAuditLogsAction(params: {
  page?: number;
  pageSize?: number;
  dateRange?: DateRangeOption;
}) {
  const session = await getSessionOrRedirect();
  if (!requireRole(session, 'super_admin')) {
    throw new Error('Forbidden');
  }
  return await getPaginatedSystemAuditLogs(params);
}

export async function fetchActiveSessionsAction(params: { page?: number; pageSize?: number }) {
  const session = await getSessionOrRedirect();
  if (!requireRole(session, 'super_admin')) {
    throw new Error('Forbidden');
  }
  return await getPaginatedActiveSessions(params);
}

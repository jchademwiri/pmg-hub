import { notFound } from 'next/navigation';
import { getScopedPortalDb } from '@/lib/portal-session';
import { projectScheduleEntries, getProjectChecklist, getAllDivisions } from '@pmg/db';
import { eq, and } from 'drizzle-orm';
import { ProjectDetailsClient } from './project-details-client';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const dynamic = 'force-dynamic';

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function PortalProjectDetailsPage({ params }: PageProps) {
  const { client, run } = await getScopedPortalDb();
  const { id } = await params;
  if (!UUID_RE.test(id)) {
    notFound();
  }

  // Fetch project details and verify ownership within RLS client context
  let project;
  try {
    project = await run(async (db) => {
      const [row] = await db
        .select()
        .from(projectScheduleEntries)
        .where(
          and(eq(projectScheduleEntries.id, id), eq(projectScheduleEntries.clientId, client.id)),
        )
        .limit(1);
      return row;
    });
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    console.error('❌ Error fetching project details in PortalProjectDetailsPage:', {
      message: err.message,
      stack: err.stack,
      cause: err.cause,
    });
    throw error;
  }

  if (!project) {
    notFound();
  }

  const [divisions, checklist] = await Promise.all([getAllDivisions(), getProjectChecklist(id)]);

  return (
    <ProjectDetailsClient project={project} divisions={divisions} initialChecklist={checklist} />
  );
}

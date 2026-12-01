import type { Metadata, Viewport } from 'next';
import { cookies, headers } from 'next/headers';
import { getAllDivisions, getAllExpenseCategories } from '@pmg/db';
import { auth } from '@/lib/auth';
import { getSASTToday } from '@/lib/format';
import {
  QUICK_SNAP_COOKIE_NAME,
  isQuickSnapConfigured,
  verifyQuickSnapToken,
} from '@/lib/quick-snap-auth';
import { SnapClient } from './snap-client';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Quick Receipt Snap',
  description: 'Snap receipts on the go into your PMG Admin approval inbox.',
  appleWebApp: {
    capable: true,
    title: 'Quick Snap',
    statusBarStyle: 'default',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
};

export default async function QuickSnapStandalonePage() {
  const cookieStore = await cookies();
  const snapToken = cookieStore.get(QUICK_SNAP_COOKIE_NAME)?.value;
  const hasValidPinCookie = verifyQuickSnapToken(snapToken);

  let isAdminLoggedIn = false;
  try {
    const reqHeaders = await headers();
    const session = await auth.api.getSession({ headers: reqHeaders });
    if (session?.user && (session.user as { isActive?: boolean }).isActive !== false) {
      isAdminLoggedIn = true;
    }
  } catch {
    // Ignore session lookup errors for unauthenticated mobile visitors
  }

  const isUnlocked = hasValidPinCookie || isAdminLoggedIn;
  const isConfigured = isQuickSnapConfigured();

  // Only load divisions & categories once unlocked so locked visitors see zero org data
  let divisions: { id: string; name: string }[] = [];
  let categories: string[] = [];
  let defaultDivisionId = '';

  if (isUnlocked) {
    const [allDivisions, allCategories] = await Promise.all([
      getAllDivisions(),
      getAllExpenseCategories(),
    ]);
    divisions = allDivisions.map((d) => ({ id: d.id, name: d.name }));
    categories = allCategories.map((c) => c.name);
    const defaultDiv =
      divisions.find((d) => d.name.toLowerCase().includes('tenderedge') || d.name === 'TES') ??
      divisions[0];
    defaultDivisionId = defaultDiv?.id ?? '';
  }

  return (
    <main className="min-h-dvh bg-background text-foreground px-4 py-6 flex flex-col items-center justify-start">
      <SnapClient
        isUnlocked={isUnlocked}
        isConfigured={isConfigured}
        isAdminLoggedIn={isAdminLoggedIn}
        divisions={divisions}
        defaultDivisionId={defaultDivisionId}
        categories={categories}
        todayStr={getSASTToday()}
      />
    </main>
  );
}

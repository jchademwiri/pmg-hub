import * as React from 'react';
import { cookies, headers } from 'next/headers';
import { getPortalSessionOrRedirect } from '@/lib/portal-session';
import { PortalShell } from '@/components/portal-shell';
import { resolvePortalBrandByHost } from '@/lib/brand';

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const { client, isAdmin } = await getPortalSessionOrRedirect();

  // Check if an admin is currently impersonating a client (either production or dev mode)
  const [cookieStore, headerList] = await Promise.all([cookies(), headers()]);
  const brand = resolvePortalBrandByHost(
    headerList.get('x-forwarded-host') || headerList.get('host'),
  );
  const isImpersonating =
    isAdmin &&
    !!(
      cookieStore.get('impersonate_client_id')?.value ||
      cookieStore.get('dev_impersonate_client_id')?.value
    );

  return (
    <>
      <PortalShell client={client} isImpersonating={isImpersonating} brand={brand}>
        {children}
      </PortalShell>
    </>
  );
}

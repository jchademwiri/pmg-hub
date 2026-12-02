export type PortalBrandKey = 'pmg' | 'tes';

export interface PortalBrand {
  key: PortalBrandKey;
  companyName: string;
  portalTitle: string;
  portalDescription: string;
  supportEmail: string;
  websiteUrl: string;
  primaryColorHex: string;
}

export const PMG_PORTAL_BRAND: PortalBrand = {
  key: 'pmg',
  companyName: 'Playhouse Media Group',
  portalTitle: 'PMG Client Portal',
  portalDescription: 'Playhouse Media Group Client Billing & Self-Service Portal',
  supportEmail: 'billing@playhousemedia.co.za',
  websiteUrl: 'https://playhousemedia.co.za',
  primaryColorHex: '#2563eb',
};

export const TES_PORTAL_BRAND: PortalBrand = {
  key: 'tes',
  companyName: 'Tender Edge Solutions',
  portalTitle: 'TES Client Portal',
  portalDescription: 'Tender Edge Solutions Client Billing & Self-Service Portal',
  supportEmail: 'tenders@tenderedgesolutions.co.za',
  websiteUrl: 'https://tenderedgesolutions.co.za',
  primaryColorHex: '#c9a227',
};

const PORTAL_HOST_ALLOWLIST = new Set([
  'portal.playhousemedia.co.za',
  'portal.tenderedgesolutions.co.za',
  'client.playhousemedia.co.za',
]);

/**
 * Resolves the portal brand (PMG vs TES) from a request hostname or Host header.
 */
export function resolvePortalBrandByHost(host?: string | null): PortalBrand {
  const normalized = (host ?? '').trim().split(',')[0]?.split(':')[0]?.toLowerCase() ?? '';
  if (normalized.includes('tenderedgesolutions')) {
    return TES_PORTAL_BRAND;
  }
  return PMG_PORTAL_BRAND;
}

/**
 * Normalizes a request Host header to an allowed production portal origin when valid.
 */
export function resolveAllowedPortalOrigin(host?: string | null): string | null {
  const normalized = (host ?? '').trim().split(',')[0]?.split(':')[0]?.toLowerCase() ?? '';
  if (!normalized || !PORTAL_HOST_ALLOWLIST.has(normalized)) {
    return null;
  }
  return `https://${normalized}`;
}

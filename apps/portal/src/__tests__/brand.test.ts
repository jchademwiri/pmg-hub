import { describe, it, expect } from 'vitest';
import {
  PMG_PORTAL_BRAND,
  TES_PORTAL_BRAND,
  resolvePortalBrandByHost,
  resolveAllowedPortalOrigin,
} from '../lib/brand';

describe('Portal Brand & Origin Resolver', () => {
  it('resolves TES brand for Tender Edge Solutions portal hosts', () => {
    expect(resolvePortalBrandByHost('portal.tenderedgesolutions.co.za')).toEqual(TES_PORTAL_BRAND);
    expect(resolvePortalBrandByHost('PORTAL.TENDEREDGESOLUTIONS.CO.ZA:443')).toEqual(
      TES_PORTAL_BRAND,
    );
    expect(TES_PORTAL_BRAND.websiteUrl).toBe('https://tenderedgesolutions.co.za');
  });

  it('defaults to PMG brand for PMG, localhost, or unknown hosts', () => {
    expect(resolvePortalBrandByHost('portal.playhousemedia.co.za')).toEqual(PMG_PORTAL_BRAND);
    expect(resolvePortalBrandByHost('localhost:3001')).toEqual(PMG_PORTAL_BRAND);
    expect(resolvePortalBrandByHost(null)).toEqual(PMG_PORTAL_BRAND);
  });

  it('only returns HTTPS origins for allowlisted portal hosts', () => {
    expect(resolveAllowedPortalOrigin('portal.playhousemedia.co.za')).toBe(
      'https://portal.playhousemedia.co.za',
    );
    expect(resolveAllowedPortalOrigin('portal.tenderedgesolutions.co.za:443')).toBe(
      'https://portal.tenderedgesolutions.co.za',
    );
    expect(resolveAllowedPortalOrigin('client.playhousemedia.co.za')).toBe(
      'https://client.playhousemedia.co.za',
    );
    expect(resolveAllowedPortalOrigin('evil.attacker.com')).toBeNull();
    expect(resolveAllowedPortalOrigin('')).toBeNull();
  });
});

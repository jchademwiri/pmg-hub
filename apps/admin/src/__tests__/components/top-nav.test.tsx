import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';

const mockUsePathname = vi.fn<() => string>();

vi.mock('next/navigation', () => ({
  usePathname: () => mockUsePathname(),
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...props
  }: {
    href: string;
    children: React.ReactNode;
    [key: string]: unknown;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock('@/components/ui/sidebar', () => ({
  SidebarTrigger: () => <button type="button" data-testid="sidebar-trigger" />,
}));

vi.mock('@/components/ui/theme-toggle', () => ({
  ThemeToggle: () => <button type="button" data-testid="theme-toggle" />,
}));

vi.mock('@/components/navigation/top-nav-quick-actions', () => ({
  TopNavQuickActions: () => <div data-testid="top-nav-quick-actions" />,
}));

vi.mock('@/components/navigation/page-header-context', () => ({
  usePageHeader: () => ({
    total: null,
    totalVariant: 'default',
    customLabel: null,
    rightContent: null,
  }),
}));

import { TopNav } from '@/components/navigation/top-nav';

describe('TopNav', () => {
  beforeEach(() => {
    mockUsePathname.mockReset();
  });

  it('renders Quick Receipt Snap link right before ThemeToggle on regular and deep routes', () => {
    mockUsePathname.mockReturnValue('/billing/invoices/123e4567-e89b-12d3-a456-426614174000');
    const { container } = render(<TopNav />);

    const snapLink = screen.getByRole('link', { name: 'Quick Receipt Snap' });
    expect(snapLink).toHaveAttribute('href', '/snap');
    expect(snapLink).toHaveAttribute('title', 'Quick Receipt Snap');

    const themeToggle = screen.getByTestId('theme-toggle');
    expect(
      Boolean(snapLink.compareDocumentPosition(themeToggle) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
    expect(container.querySelector('header')).toBeInTheDocument();
  });

  it('hides Quick Receipt Snap button when already on /snap', () => {
    mockUsePathname.mockReturnValue('/snap');
    render(<TopNav />);

    expect(screen.queryByRole('link', { name: 'Quick Receipt Snap' })).not.toBeInTheDocument();
    expect(screen.getByTestId('theme-toggle')).toBeInTheDocument();
  });
});

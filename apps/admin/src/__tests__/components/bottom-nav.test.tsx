import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';

const mockUsePathname = vi.fn<() => string>();
const mockUseIsMobile = vi.fn<() => boolean>();
const mockSetOpenMobile = vi.fn();
let mockOpenMobile = false;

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

vi.mock('@/hooks/use-mobile', () => ({
  useIsMobile: () => mockUseIsMobile(),
}));

vi.mock('@/components/ui/sidebar', () => ({
  useSidebar: () => ({
    openMobile: mockOpenMobile,
    setOpenMobile: mockSetOpenMobile,
  }),
}));

import { BottomNav } from '@/components/navigation/bottom-nav';

describe('BottomNav', () => {
  beforeEach(() => {
    mockUsePathname.mockReset();
    mockUseIsMobile.mockReset();
    mockSetOpenMobile.mockReset();
    mockOpenMobile = false;
    mockUseIsMobile.mockReturnValue(true);
  });

  it('renders 5 slots with center Snap button in a grid-cols-5 layout', () => {
    mockUsePathname.mockReturnValue('/dashboard');
    const { container } = render(<BottomNav />);

    const grid = container.querySelector('.grid-cols-5');
    expect(grid).toBeInTheDocument();

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(4);
    expect(links[0]).toHaveAttribute('href', '/dashboard');
    expect(links[1]).toHaveAttribute('href', '/relationships/clients');
    expect(links[2]).toHaveAttribute('href', '/snap');
    expect(links[2]).toHaveAttribute('aria-label', 'Snap Receipt');
    expect(links[3]).toHaveAttribute('href', '/billing');

    // Center Snap circle guarantees >= 44x44px tap target
    const snapIconCircle = links[2].querySelector('span');
    expect(snapIconCircle?.className).toContain('min-h-[44px]');
    expect(snapIconCircle?.className).toContain('min-w-[44px]');

    const moreBtn = screen.getByRole('button', { name: /more/i });
    expect(moreBtn).toBeInTheDocument();
    fireEvent.click(moreBtn);
    expect(mockSetOpenMobile).toHaveBeenCalledWith(true);
  });

  it('hides on /snap and other deep pages', () => {
    mockUsePathname.mockReturnValue('/snap');
    const { container: c1 } = render(<BottomNav />);
    expect(c1).toBeEmptyDOMElement();

    mockUsePathname.mockReturnValue('/billing/invoices/new');
    const { container: c2 } = render(<BottomNav />);
    expect(c2).toBeEmptyDOMElement();
  });

  it('hides on non-mobile viewports', () => {
    mockUseIsMobile.mockReturnValue(false);
    mockUsePathname.mockReturnValue('/dashboard');
    const { container } = render(<BottomNav />);
    expect(container).toBeEmptyDOMElement();
  });
});

'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { LayoutDashboard, Users, Camera, Receipt, Menu } from 'lucide-react';
import { useSidebar } from '@/components/ui/sidebar';
import { useIsMobile } from '@/hooks/use-mobile';

export function BottomNav() {
  const pathname = usePathname();
  const { setOpenMobile, openMobile } = useSidebar();
  const isMobile = useIsMobile();

  if (!isMobile) return null;

  // Hide on detail/form pages to allow Sticky Action Bars to anchor to the bottom
  const isDeepPage = pathname.match(
    /\/(new|add|edit|invite|snap|quick|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(\/|$)/i,
  );
  if (isDeepPage) return null;

  return (
    <nav
      aria-label="Mobile bottom navigation"
      className="md:hidden fixed bottom-0 left-0 right-0 z-40 border-t border-border bg-card/95 backdrop-blur-md print:hidden"
      style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 8px)' }}
    >
      <div className="grid grid-cols-5 h-16 px-2 w-full">
        <Link
          href="/dashboard"
          aria-current={pathname === '/dashboard' ? 'page' : undefined}
          className={`flex flex-col items-center justify-center w-full h-full space-y-1 ${pathname === '/dashboard' ? 'text-primary' : 'text-muted-foreground hover:text-foreground'}`}
        >
          <LayoutDashboard className="size-5" />
          <span className="text-[10px] font-medium">Dashboard</span>
        </Link>
        <Link
          href="/relationships/clients"
          aria-current={pathname.startsWith('/relationships/clients') ? 'page' : undefined}
          className={`flex flex-col items-center justify-center w-full h-full space-y-1 ${pathname.startsWith('/relationships/clients') ? 'text-primary' : 'text-muted-foreground hover:text-foreground'}`}
        >
          <Users className="size-5" />
          <span className="text-[10px] font-medium">Clients</span>
        </Link>
        <Link
          href="/snap"
          aria-label="Snap Receipt"
          aria-current={pathname === '/snap' ? 'page' : undefined}
          className="flex flex-col items-center justify-center w-full h-full min-h-[44px] min-w-[44px]"
        >
          <span className="flex items-center justify-center size-11 min-h-[44px] min-w-[44px] rounded-full bg-primary text-primary-foreground shadow-md ring-4 ring-card -mt-3 transition-transform active:scale-95">
            <Camera className="size-5" aria-hidden="true" />
          </span>
          <span className="text-[10px] font-semibold text-primary mt-0.5">Snap</span>
        </Link>
        <Link
          href="/billing"
          aria-current={pathname.startsWith('/billing') ? 'page' : undefined}
          className={`flex flex-col items-center justify-center w-full h-full space-y-1 ${pathname.startsWith('/billing') ? 'text-primary' : 'text-muted-foreground hover:text-foreground'}`}
        >
          <Receipt className="size-5" />
          <span className="text-[10px] font-medium">Billing</span>
        </Link>
        <button
          type="button"
          aria-expanded={openMobile}
          onClick={() => setOpenMobile(!openMobile)}
          className={`flex flex-col items-center justify-center w-full h-full space-y-1 ${openMobile ? 'text-primary' : 'text-muted-foreground hover:text-foreground'}`}
        >
          <Menu className="size-5" />
          <span className="text-[10px] font-medium">More</span>
        </button>
      </div>
    </nav>
  );
}

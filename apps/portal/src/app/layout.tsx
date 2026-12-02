import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { Geist, Geist_Mono } from 'next/font/google';
import './globals.css';
import { Toaster } from 'sonner';
import { resolvePortalBrandByHost } from '@/lib/brand';

const geistSans = Geist({
  variable: '--font-geist-sans',
  subsets: ['latin'],
});

const geistMono = Geist_Mono({
  variable: '--font-geist-mono',
  subsets: ['latin'],
});

export async function generateMetadata(): Promise<Metadata> {
  const h = await headers();
  const brand = resolvePortalBrandByHost(h.get('x-forwarded-host') || h.get('host'));
  return {
    title: {
      default: brand.portalTitle,
      template: `%s | ${brand.portalTitle}`,
    },
    description: brand.portalDescription,
  };
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased bg-[#080c14] text-foreground overflow-x-hidden`}
        suppressHydrationWarning
      >
        {children}
        <Toaster theme="dark" closeButton position="top-right" />
      </body>
    </html>
  );
}

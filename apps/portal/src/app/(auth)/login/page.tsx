'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { authClient } from '@/lib/auth-client';
import { Loader2, Mail, KeyRound, ArrowRight, ShieldCheck, UserCheck, Search } from 'lucide-react';
import { toast } from 'sonner';
import { getDevClientsAction, loginAsDevClientAction } from '@/app/actions/dev-auth';
import { PMG_PORTAL_BRAND, resolvePortalBrandByHost } from '@/lib/brand';

export default function LoginPage() {
  const router = useRouter();
  const [brand, setBrand] = React.useState(PMG_PORTAL_BRAND);
  const [email, setEmail] = React.useState('');
  const [otpCode, setOtpCode] = React.useState('');
  const [isPending, setIsPending] = React.useState(false);
  const [isSent, setIsSent] = React.useState(false);
  const [useOtp, setUseOtp] = React.useState(false);

  const [devClients, setDevClients] = React.useState<
    Array<{ id: string; name: string; businessName: string | null; email: string | null }>
  >([]);
  const [selectedDevClient, setSelectedDevClient] = React.useState<string>('');
  const [devClientSearch, setDevClientSearch] = React.useState<string>('');
  const [isDevLoading, setIsDevLoading] = React.useState(false);

  const filteredDevClients = React.useMemo(() => {
    const q = devClientSearch.toLowerCase().trim();
    if (!q) return devClients;
    return devClients.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        (c.businessName || '').toLowerCase().includes(q) ||
        (c.email || '').toLowerCase().includes(q),
    );
  }, [devClients, devClientSearch]);

  React.useEffect(() => {
    setBrand(resolvePortalBrandByHost(window.location.hostname));

    // Clear any lingering impersonation cookies when accessing the login page
    document.cookie = 'impersonate_client_id=; path=/; max-age=0; SameSite=Lax';
    document.cookie = 'dev_impersonate_client_id=; path=/; max-age=0; SameSite=Lax';

    if (process.env.NODE_ENV !== 'production') {
      getDevClientsAction().then((clients) => {
        if (clients && clients.length > 0) {
          setDevClients(clients);
          setSelectedDevClient(clients[0].id);
        }
      });
    }
  }, []);

  async function handleSendMagicLink(e: React.FormEvent) {
    e.preventDefault();
    if (!email) return;

    setIsPending(true);
    try {
      const { error } = await authClient.signIn.magicLink({
        email: email.trim().toLowerCase(),
        callbackURL: '/dashboard',
      });

      if (error) {
        toast.error(error.message || 'Failed to send magic link. Please check your email.');
      } else {
        setIsSent(true);
        toast.success('Magic link sent successfully!');
      }
    } catch (err) {
      console.error(err);
      toast.error('An unexpected error occurred. Please try again.');
    } finally {
      setIsPending(false);
    }
  }

  async function handleVerifyOtp(e: React.FormEvent) {
    e.preventDefault();
    if (!email || !otpCode) return;

    setIsPending(true);
    try {
      // Prepared for V1.5 OTP verification
      toast.info(
        'OTP verification is being enabled. Please use the Magic Link sent to your email.',
      );
    } catch (err) {
      console.error(err);
    } finally {
      setIsPending(false);
    }
  }

  async function handleDevLogin(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedDevClient) return;
    setIsDevLoading(true);
    try {
      const res = await loginAsDevClientAction(selectedDevClient);
      if (res.success) {
        toast.success('Switched user in Dev Mode. Redirecting...');
        router.push('/dashboard');
        router.refresh();
      } else {
        toast.error(res.error || 'Failed to switch user.');
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Dev switch failed';
      toast.error(message);
    } finally {
      setIsDevLoading(false);
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[#0a0f1d] bg-[url('/images/portal-login-bg.png')] bg-cover bg-center bg-no-repeat bg-fixed px-4 py-12 font-sans text-foreground">
      {/* Dark overlay for contrast */}
      <div className="absolute inset-0 bg-black/60 mix-blend-multiply pointer-events-none" />

      {/* Glow Effects */}
      <div className="absolute -left-1/4 -top-1/4 h-[80vh] w-[80vh] rounded-full bg-blue-600/20 blur-[120px] pointer-events-none" />
      <div className="absolute -right-1/4 -bottom-1/4 h-[80vh] w-[80vh] rounded-full bg-indigo-600/20 blur-[120px] pointer-events-none" />

      <div className="w-full max-w-md z-10 animate-in fade-in zoom-in-95 duration-1000">
        {/* Brand / Logo */}
        <div className="mb-8 flex flex-col items-center text-center">
          <div className="flex size-12 items-center justify-center rounded-xl bg-gradient-to-tr from-blue-600 to-indigo-500 shadow-lg shadow-blue-500/20">
            <ShieldCheck className="size-6 text-white" />
          </div>
          <h1 className="mt-4 text-2xl font-bold tracking-tight text-white">{brand.companyName}</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Client Billing & Self-Service Portal
          </p>
        </div>

        {/* Card */}
        <div className="rounded-2xl border border-white/5 bg-white/[0.02] p-8 backdrop-blur-xl shadow-2xl">
          {isSent ? (
            <div className="flex flex-col items-center text-center py-4 animate-in fade-in zoom-in duration-300">
              <div className="flex size-14 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-400 mb-4">
                <Mail className="size-6 animate-pulse" />
              </div>
              <h2 className="text-lg font-semibold text-white">Check your email</h2>
              <p className="mt-2 text-sm text-muted-foreground leading-relaxed">
                We&apos;ve sent a secure, passwordless login link to{' '}
                <span className="font-medium text-blue-400">{email}</span>.
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                The link is valid for 10 minutes.
              </p>
              <button
                type="button"
                onClick={() => setIsSent(false)}
                className="mt-6 text-xs text-blue-400 hover:text-blue-300 transition-colors font-medium"
              >
                Back to login
              </button>
            </div>
          ) : (
            <form onSubmit={useOtp ? handleVerifyOtp : handleSendMagicLink} className="space-y-5">
              <div>
                <h2 className="text-lg font-semibold text-white">
                  {useOtp ? 'Sign in with a code' : 'Welcome back'}
                </h2>
                <p className="mt-1 text-xs text-muted-foreground">
                  {useOtp
                    ? 'Enter the 6-digit code sent to your email.'
                    : 'Enter your registered email address to receive a secure login link.'}
                </p>
              </div>

              <div className="space-y-4">
                {/* Email Input */}
                <div className="relative">
                  <span className="absolute inset-y-0 left-3 flex items-center text-muted-foreground/50">
                    <Mail className="size-4" />
                  </span>
                  <input
                    type="email"
                    placeholder="name@company.com"
                    required
                    disabled={isPending}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="h-10 w-full rounded-lg border border-white/10 bg-white/[0.03] pl-10 pr-4 text-sm text-white placeholder-muted-foreground/50 outline-none transition-all focus:border-blue-500/50 focus:bg-white/[0.05] focus:ring-2 focus:ring-blue-500/10 disabled:opacity-50"
                  />
                </div>

                {/* OTP Code Input (Conditional) */}
                {useOtp && (
                  <div className="relative animate-in slide-in-from-top-2 duration-200">
                    <span className="absolute inset-y-0 left-3 flex items-center text-muted-foreground/50">
                      <KeyRound className="size-4" />
                    </span>
                    <input
                      type="text"
                      placeholder="6-digit code"
                      maxLength={6}
                      required
                      disabled={isPending}
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value)}
                      className="h-10 w-full rounded-lg border border-white/10 bg-white/[0.03] pl-10 pr-4 text-sm text-white placeholder-muted-foreground/50 outline-none transition-all focus:border-blue-500/50 focus:bg-white/[0.05] focus:ring-2 focus:ring-blue-500/10 disabled:opacity-50 tracking-widest font-mono"
                    />
                  </div>
                )}
              </div>

              {/* Submit Button */}
              <button
                type="submit"
                disabled={isPending || !email}
                className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-blue-600 text-sm font-medium text-white shadow-lg shadow-blue-600/25 transition-all hover:bg-blue-500 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50"
              >
                {isPending ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <>
                    <span>{useOtp ? 'Verify & Sign In' : 'Send Login Link'}</span>
                    <ArrowRight className="size-4" />
                  </>
                )}
              </button>

              {/* Toggle Login Method */}
              <div className="text-center pt-1 border-t border-white/5">
                <button
                  type="button"
                  onClick={() => setUseOtp(!useOtp)}
                  className="text-xs text-muted-foreground hover:text-white transition-colors"
                >
                  {useOtp ? 'Use magic link instead' : 'Use a 6-digit code instead'}
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Development Mode Quick User Switcher */}
        {devClients.length > 0 && (
          <div className="mt-6 rounded-2xl border border-amber-500/20 bg-amber-500/[0.04] p-5 backdrop-blur-xl shadow-xl animate-in fade-in duration-500">
            <div className="flex items-center gap-2 mb-2 text-amber-400">
              <UserCheck className="size-4" />
              <h3 className="text-xs font-semibold uppercase tracking-wider">
                Dev Mode User Selector
              </h3>
            </div>
            <p className="text-xs text-muted-foreground mb-3">
              Select any active client from your local database to switch login in 1 click:
            </p>
            <form onSubmit={handleDevLogin} className="space-y-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={devClientSearch}
                  onChange={(e) => {
                    const val = e.target.value;
                    setDevClientSearch(val);
                    const q = val.toLowerCase().trim();
                    const matches = q
                      ? devClients.filter(
                          (c) =>
                            c.name.toLowerCase().includes(q) ||
                            (c.businessName || '').toLowerCase().includes(q) ||
                            (c.email || '').toLowerCase().includes(q),
                        )
                      : devClients;
                    if (matches.length > 0 && !matches.some((c) => c.id === selectedDevClient)) {
                      setSelectedDevClient(matches[0].id);
                    }
                  }}
                  placeholder="Search client by company, contact, or email…"
                  disabled={isDevLoading}
                  className="h-9 w-full rounded-lg border border-white/15 bg-[#0f172a] pl-8 pr-3 text-xs text-white placeholder:text-slate-500 outline-none focus:border-amber-500/50"
                />
              </div>
              <select
                value={selectedDevClient}
                onChange={(e) => setSelectedDevClient(e.target.value)}
                disabled={isDevLoading || filteredDevClients.length === 0}
                className="h-9 w-full rounded-lg border border-white/15 bg-[#0f172a] px-3 text-xs text-white outline-none focus:border-amber-500/50"
              >
                {filteredDevClients.length === 0 ? (
                  <option value="" className="bg-[#0f172a] text-slate-400">
                    No matching clients found
                  </option>
                ) : (
                  filteredDevClients.map((c) => (
                    <option key={c.id} value={c.id} className="bg-[#0f172a] text-white">
                      {c.name} {c.businessName ? `(${c.businessName})` : ''}{' '}
                      {c.email ? `• ${c.email}` : ''}
                    </option>
                  ))
                )}
              </select>
              <button
                type="submit"
                disabled={isDevLoading || !selectedDevClient}
                className="flex h-8 w-full items-center justify-center gap-1.5 rounded-lg bg-amber-500/20 border border-amber-500/40 text-xs font-medium text-amber-300 hover:bg-amber-500/30 transition-colors disabled:opacity-50"
              >
                {isDevLoading ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  'Log In As Selected Client'
                )}
              </button>
            </form>
          </div>
        )}

        {/* Footer */}
        <p className="mt-8 text-center text-xs text-muted-foreground/60">
          Security provided by Better Auth. Unauthorized access is strictly prohibited.
        </p>
      </div>
    </div>
  );
}

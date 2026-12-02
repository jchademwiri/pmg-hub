'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Camera,
  CheckCircle2,
  Lock,
  ShieldCheck,
  Upload,
  Inbox,
  FileText,
  X,
  Loader2,
} from 'lucide-react';
import { toast } from 'sonner';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

const OCR_SUPPORTED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_OCR_FILE_SIZE = 10 * 1024 * 1024; // 10MB
type EditableField = 'amount' | 'date' | 'description' | 'category';

const QUICK_CHIPS = [
  'Stationery',
  'Printing',
  'Transport',
  'Shipment',
  'Hosting',
  'Equipment',
] as const;

interface SnapClientProps {
  isUnlocked: boolean;
  isConfigured: boolean;
  isAdminLoggedIn: boolean;
  divisions: { id: string; name: string }[];
  defaultDivisionId: string;
  categories: string[];
  todayStr: string;
}

export function SnapClient({
  isUnlocked,
  isConfigured,
  isAdminLoggedIn,
  divisions,
  defaultDivisionId,
  categories,
  todayStr,
}: SnapClientProps) {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const manuallyEditedRef = useRef<Set<EditableField>>(new Set());
  const ocrPopulatedRef = useRef<Set<EditableField>>(new Set());
  const ocrRequestIdRef = useRef(0);

  // PIN unlock state
  const [pin, setPin] = useState('');
  const [unlocking, setUnlocking] = useState(false);

  // Capture form state
  const [submitting, setSubmitting] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState<string>('');
  const [divisionId, setDivisionId] = useState(defaultDivisionId);
  const [date, setDate] = useState(todayStr);
  const [description, setDescription] = useState('');
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [savedCount, setSavedCount] = useState(0);

  useEffect(() => {
    if (!divisionId && defaultDivisionId) {
      setDivisionId(defaultDivisionId);
    }
  }, [defaultDivisionId, divisionId]);

  useEffect(() => {
    if (
      !receiptFile ||
      !receiptFile.type.startsWith('image/') ||
      typeof URL.createObjectURL !== 'function'
    ) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(receiptFile);
    setPreviewUrl(url);
    return () => {
      if (typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(url);
      }
    };
  }, [receiptFile]);

  const chipCategories = useMemo(() => {
    return QUICK_CHIPS.map((chip) => {
      const matched = categories.find((c) => c.toLowerCase().includes(chip.toLowerCase()));
      return { label: chip, value: matched ?? chip };
    });
  }, [categories]);

  const markEdited = (field: EditableField) => {
    manuallyEditedRef.current.add(field);
    ocrPopulatedRef.current.delete(field);
  };

  const clearOcrOwnedFields = () => {
    if (ocrPopulatedRef.current.has('amount')) setAmount('');
    if (ocrPopulatedRef.current.has('description')) setDescription('');
    if (ocrPopulatedRef.current.has('category')) setCategory('');
    if (ocrPopulatedRef.current.has('date')) setDate(todayStr);
    ocrPopulatedRef.current.clear();
  };

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(pin.trim())) {
      toast.error('Enter your 6-digit PIN.');
      return;
    }
    setUnlocking(true);
    try {
      const res = await fetch('/api/quick-snap/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: pin.trim() }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        toast.error(data.error ?? 'Unable to unlock.');
        setPin('');
        return;
      }
      toast.success('Device unlocked for 30 days.');
      setPin('');
      router.refresh();
    } catch {
      toast.error('Network error. Please try again.');
    } finally {
      setUnlocking(false);
    }
  };

  const handleLock = async () => {
    await fetch('/api/quick-snap/unlock', { method: 'DELETE' });
    toast.success('Device locked.');
    router.refresh();
  };

  const clearReceipt = () => {
    setReceiptFile(null);
    setIsScanning(false);
    ocrRequestIdRef.current += 1;
    clearOcrOwnedFields();
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleReceiptChange = (file: File | null) => {
    setReceiptFile(file);
    const requestId = ++ocrRequestIdRef.current;
    clearOcrOwnedFields();

    if (
      !file ||
      !OCR_SUPPORTED_MIME_TYPES.has(file.type.toLowerCase()) ||
      file.size === 0 ||
      file.size > MAX_OCR_FILE_SIZE
    ) {
      setIsScanning(false);
      return;
    }

    const ocrFormData = new FormData();
    ocrFormData.set('receipt', file);
    if (categories.length > 0) {
      ocrFormData.set('categories', JSON.stringify(categories));
    }

    setIsScanning(true);
    void fetch('/api/quick-snap/ocr', {
      method: 'POST',
      body: ocrFormData,
    })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as {
          skipped?: boolean;
          data?: {
            amount: number | null;
            date: string | null;
            vendor: string | null;
            category: string | null;
            description: string | null;
          };
        };
      })
      .then((payload) => {
        if (requestId !== ocrRequestIdRef.current) return;
        if (!payload || payload.skipped || !payload.data) return;

        const {
          amount: ocrAmount,
          date: ocrDate,
          vendor,
          category: ocrCategory,
          description: ocrDesc,
        } = payload.data;

        if (ocrAmount !== null && ocrAmount > 0 && !manuallyEditedRef.current.has('amount')) {
          setAmount(ocrAmount.toFixed(2));
          ocrPopulatedRef.current.add('amount');
        }

        if (ocrDate && ocrDate <= todayStr && !manuallyEditedRef.current.has('date')) {
          setDate(ocrDate);
          ocrPopulatedRef.current.add('date');
        }

        const nextDescription =
          vendor && ocrDesc
            ? ocrDesc.toLowerCase().includes(vendor.toLowerCase())
              ? ocrDesc
              : `${vendor} — ${ocrDesc}`
            : vendor || ocrDesc || '';

        if (nextDescription && !manuallyEditedRef.current.has('description')) {
          setDescription(nextDescription);
          ocrPopulatedRef.current.add('description');
        }

        if (ocrCategory && !manuallyEditedRef.current.has('category')) {
          const matchedCategory =
            categories.find((c) => c.toLowerCase() === ocrCategory.toLowerCase()) ??
            chipCategories.find((c) => c.value.toLowerCase() === ocrCategory.toLowerCase())?.value;
          if (matchedCategory) {
            setCategory(matchedCategory);
            ocrPopulatedRef.current.add('category');
          }
        }
      })
      .catch(() => {
        // Keep manual entry unblocked when OCR fails
      })
      .finally(() => {
        if (requestId === ocrRequestIdRef.current) {
          setIsScanning(false);
        }
      });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const trimmedAmount = amount.trim();
    if (trimmedAmount !== '') {
      const numeric = Number(trimmedAmount);
      if (!Number.isFinite(numeric) || numeric <= 0) {
        toast.error('Amount must be greater than R0 (or leave blank to enter on approval).');
        return;
      }
    }

    if (!receiptFile && !trimmedAmount) {
      toast.error('Snap a receipt photo/PDF or enter an amount.');
      return;
    }

    const fd = new FormData();
    fd.set('date', date);
    if (divisionId) fd.set('divisionId', divisionId);
    if (category) fd.set('category', category);
    if (trimmedAmount) fd.set('amount', Number(trimmedAmount).toFixed(2));
    if (description.trim()) fd.set('description', description.trim());
    if (receiptFile) fd.set('receipt', receiptFile);

    setSubmitting(true);
    try {
      const res = await fetch('/api/quick-snap/submit', {
        method: 'POST',
        body: fd,
      });
      const data = (await res.json()) as { error?: string };
      if (res.status === 401) {
        toast.error(data.error ?? 'Session locked. Please re-enter PIN.');
        router.refresh();
        return;
      }
      if (!res.ok) {
        toast.error(data.error ?? 'Failed to save receipt draft.');
        return;
      }

      toast.success('Saved to Approval Inbox — review & post once logged in.');
      setSavedCount((c) => c + 1);
      setAmount('');
      setDescription('');
      setCategory('');
      setDate(todayStr);
      manuallyEditedRef.current.clear();
      ocrPopulatedRef.current.clear();
      clearReceipt();
    } catch {
      toast.error('Network error while uploading receipt. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  // ── LOCKED VIEW (6-DIGIT PIN) ────────────────────────────────────────────────
  if (!isUnlocked) {
    return (
      <div className="w-full max-w-sm mt-10">
        <Card>
          <CardHeader className="text-center pb-3">
            <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
              <ShieldCheck className="h-6 w-6" />
            </div>
            <CardTitle className="text-xl">Quick Receipt Snap</CardTitle>
            <CardDescription>
              Enter your 6-digit PIN to unlock receipt capture on this device for 30 days.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {!isConfigured ? (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300 text-center">
                Quick Receipt Snap is disabled until a 6-digit{' '}
                <code className="font-mono font-semibold">QUICK_SNAP_PIN</code> is configured in
                environment variables.
              </div>
            ) : (
              <form onSubmit={handleUnlock} className="flex flex-col gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="quick-snap-pin" className="sr-only">
                    6-Digit PIN
                  </Label>
                  <Input
                    id="quick-snap-pin"
                    type="password"
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    autoComplete="one-time-code"
                    autoFocus
                    placeholder="••••••"
                    value={pin}
                    onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    className="text-center text-2xl tracking-[0.5em] font-mono h-12"
                    required
                  />
                </div>
                <Button
                  type="submit"
                  size="lg"
                  className="w-full"
                  disabled={unlocking || pin.length !== 6}
                >
                  {unlocking ? 'Unlocking...' : 'Unlock for 30 Days'}
                </Button>
              </form>
            )}
            <div className="mt-4 pt-3 border-t text-center">
              <Link
                href="/login"
                className="text-xs text-muted-foreground hover:text-foreground underline-offset-4 hover:underline"
              >
                Sign in to full PMG Admin
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  // ── UNLOCKED CAPTURE VIEW ────────────────────────────────────────────────────
  return (
    <div className="w-full max-w-lg flex flex-col gap-4 pb-10">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Camera className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-sm font-semibold leading-tight">Quick Receipt Snap</h1>
            <p className="text-[11px] text-muted-foreground">
              Saves to Approval Inbox (not posted to GL yet)
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {isAdminLoggedIn && (
            <Button variant="outline" size="sm" asChild className="text-xs">
              <Link href="/finance/expenses">
                <Inbox className="h-3.5 w-3.5 mr-1.5" /> Inbox
              </Link>
            </Button>
          )}
          {!isAdminLoggedIn && (
            <Button
              variant="ghost"
              size="sm"
              onClick={handleLock}
              className="text-xs text-muted-foreground"
            >
              <Lock className="h-3.5 w-3.5 mr-1" /> Lock
            </Button>
          )}
        </div>
      </div>

      {savedCount > 0 && (
        <div
          role="status"
          className="flex items-center justify-between rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300"
        >
          <span className="inline-flex items-center gap-1.5 font-medium">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {savedCount} {savedCount === 1 ? 'receipt' : 'receipts'} saved to Approval Inbox this
            session
          </span>
          {isAdminLoggedIn && (
            <Link href="/finance/expenses" className="font-semibold underline underline-offset-2">
              Approve
            </Link>
          )}
        </div>
      )}

      <Card>
        <CardContent className="pt-5">
          <form onSubmit={handleSubmit} className="flex flex-col gap-5">
            {/* Receipt Camera / File Capture */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label>Receipt Photo / PDF</Label>
                {isScanning && (
                  <span
                    role="status"
                    className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 text-primary px-2.5 py-0.5 text-xs font-medium"
                  >
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Scanning receipt...
                  </span>
                )}
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,application/pdf"
                capture="environment"
                className="hidden"
                onChange={(e) => handleReceiptChange(e.target.files?.[0] ?? null)}
              />

              {receiptFile ? (
                <div className="relative rounded-xl border border-emerald-500/40 bg-emerald-500/5 p-3 flex items-center gap-3">
                  {previewUrl ? (
                    <img
                      src={previewUrl}
                      alt="Captured receipt preview"
                      className="h-16 w-16 rounded-lg object-cover border shrink-0"
                    />
                  ) : (
                    <div className="h-16 w-16 rounded-lg bg-muted flex items-center justify-center shrink-0">
                      <FileText className="h-6 w-6 text-muted-foreground" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium truncate text-foreground">
                      {receiptFile.name}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {(receiptFile.size / 1024).toFixed(0)} KB · Ready to upload
                    </p>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="mt-1 text-xs font-medium text-primary hover:underline cursor-pointer"
                    >
                      Retake / Replace
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={clearReceipt}
                    aria-label="Remove receipt"
                    className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full rounded-xl border-2 border-dashed border-border hover:border-primary/50 hover:bg-muted/30 text-muted-foreground p-6 flex flex-col items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-2 text-primary">
                    <Camera className="h-7 w-7" />
                    <Upload className="h-5 w-5" />
                  </div>
                  <span className="text-sm font-semibold text-foreground">
                    Tap to Snap Receipt or Upload Slip
                  </span>
                  <span className="text-xs">JPG, PNG, WebP, or PDF (max 10 MB)</span>
                </button>
              )}
            </div>

            {/* Optional Amount */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="snap-amount">Amount (ZAR)</Label>
                <span className="text-[11px] text-muted-foreground">
                  Optional — can fill in on approval
                </span>
              </div>
              <Input
                id="snap-amount"
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0.01"
                placeholder="0.00"
                value={amount}
                onChange={(e) => {
                  markEdited('amount');
                  setAmount(e.target.value);
                }}
                className="text-2xl font-mono h-12"
              />
            </div>

            {/* Quick Category Chips */}
            <div className="space-y-2">
              <Label>Category (Optional)</Label>
              <div className="flex flex-wrap gap-1.5">
                {chipCategories.map((chip) => {
                  const active = category === chip.value;
                  return (
                    <button
                      key={chip.label}
                      type="button"
                      onClick={() => {
                        markEdited('category');
                        setCategory(active ? '' : chip.value);
                      }}
                      className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
                        active
                          ? 'bg-primary text-primary-foreground border-primary'
                          : 'bg-background hover:bg-muted border-border text-foreground'
                      }`}
                    >
                      {chip.label}
                    </button>
                  );
                })}
              </div>
              {categories.length > 0 && (
                <Select
                  value={category}
                  onValueChange={(value) => {
                    markEdited('category');
                    setCategory(value);
                  }}
                >
                  <SelectTrigger className="min-h-9 text-xs">
                    <SelectValue placeholder="Or pick any category..." />
                  </SelectTrigger>
                  <SelectContent>
                    {categories.map((c) => (
                      <SelectItem key={c} value={c}>
                        {c}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>

            {/* Vendor / Note */}
            <div className="space-y-1.5">
              <Label htmlFor="snap-desc">Vendor / Quick Note (Optional)</Label>
              <Input
                id="snap-desc"
                placeholder="e.g. Makro paper, PostNet, Uber"
                value={description}
                onChange={(e) => {
                  markEdited('description');
                  setDescription(e.target.value);
                }}
              />
            </div>

            {/* Division & Date */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Division</Label>
                <Select value={divisionId} onValueChange={setDivisionId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Pick division" />
                  </SelectTrigger>
                  <SelectContent>
                    {divisions.map((d) => (
                      <SelectItem key={d.id} value={d.id}>
                        {d.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="snap-date">Date</Label>
                <Input
                  id="snap-date"
                  type="date"
                  value={date}
                  max={todayStr}
                  onChange={(e) => {
                    markEdited('date');
                    setDate(e.target.value);
                  }}
                  required
                />
              </div>
            </div>

            <Button type="submit" size="lg" className="w-full" disabled={submitting}>
              {submitting ? 'Uploading to Approval Inbox...' : 'Save Receipt to Inbox'}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

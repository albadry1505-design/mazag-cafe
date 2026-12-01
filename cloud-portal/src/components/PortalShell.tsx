'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  BarChart3,
  ClipboardList,
  Coffee,
  Eye,
  FileSpreadsheet,
  Globe,
  LayoutGrid,
  LogOut,
  Menu,
  Receipt,
  RefreshCw,
  Wallet,
  X,
} from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { usePortal } from '@/components/PortalContext';
import { useLang } from '@/lib/i18n';
import { formatDateTime } from '@/lib/format';

const NAV_ITEMS = [
  { href: '/', ar: 'لوحة التحكم', en: 'Dashboard', icon: BarChart3 },
  { href: '/tables', ar: 'حالة الطاولات', en: 'Live Tables', icon: LayoutGrid },
  { href: '/orders', ar: 'الطلبات والفواتير', en: 'Orders & Bills', icon: ClipboardList },
  { href: '/reports', ar: 'التقارير المالية', en: 'Financial Reports', icon: FileSpreadsheet },
  { href: '/cash', ar: 'الورديات والدرج (X/Z)', en: 'Cash Shifts & Z', icon: Wallet },
  { href: '/expenses', ar: 'المصروفات', en: 'Expenses', icon: Receipt },
] as const;

export function PortalShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { lang, toggleLang } = useLang();
  const { user, stores, activeStore, setActiveStoreId, loading } = usePortal();
  const [mobileOpen, setMobileOpen] = useState(false);

  const ar = lang === 'ar';

  const handleSignOut = async () => {
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push('/login');
    router.refresh();
  };

  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-[var(--bg)] text-[var(--text)]">
      {/* Mobile header */}
      <header className="md:hidden sticky top-0 z-30 flex items-center justify-between bg-[var(--surface)] border-b border-[var(--border)] px-4 py-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            className="p-1.5 rounded-lg border border-[var(--border)]"
            aria-label="Open menu"
          >
            <Menu size={18} />
          </button>
          <Coffee size={18} className="text-[var(--brand)]" />
          <span className="font-bold text-sm truncate max-w-[160px]">
            {activeStore?.business_name || activeStore?.name || 'Mazag Cafe'}
          </span>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 text-amber-900 px-2.5 py-0.5 text-[11px] font-semibold">
          <Eye size={12} />
          {ar ? 'قراءة فقط' : 'Read-Only'}
        </span>
      </header>

      {/* Mobile drawer backdrop */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/40 md:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed md:sticky top-0 inset-y-0 start-0 z-50 w-64 shrink-0 bg-[var(--surface)] border-e border-[var(--border)] flex flex-col transition-transform md:translate-x-0 ${
          mobileOpen
            ? 'translate-x-0'
            : ar
              ? 'translate-x-full md:translate-x-0'
              : '-translate-x-full md:translate-x-0'
        }`}
      >
        <div className="p-4 border-b border-[var(--border)] flex items-center justify-between">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[var(--brand-soft)] text-[var(--brand)] flex items-center justify-center shrink-0">
              <Coffee size={20} />
            </div>
            <div className="min-w-0">
              <p className="font-bold text-sm truncate">
                {activeStore?.business_name || activeStore?.name || 'Mazag Cafe'}
              </p>
              <p className="text-[11px] text-[var(--muted)]">
                {ar ? 'بوابة الإدارة السحابية' : 'Cloud Management'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            className="md:hidden p-1 text-[var(--muted)]"
          >
            <X size={18} />
          </button>
        </div>

        <div className="px-3 pt-3">
          <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 flex items-center gap-2 text-xs text-amber-900 font-medium">
            <Eye size={14} className="shrink-0" />
            <span>{ar ? 'وضع قراءة فقط (Read-Only)' : 'Read-Only Mode'}</span>
          </div>
        </div>

        {stores.length > 1 && (
          <div className="px-3 pt-3">
            <label className="block text-[11px] text-[var(--muted)] mb-1">
              {ar ? 'المحل' : 'Store'}
            </label>
            <select
              value={activeStore?.id ?? ''}
              onChange={(e) => setActiveStoreId(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-xs font-medium"
            >
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.business_name || s.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active =
              item.href === '/' ? pathname === '/' : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMobileOpen(false)}
                className={`flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                  active
                    ? 'bg-[var(--brand-soft)] text-[var(--brand)]'
                    : 'text-[var(--muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]'
                }`}
              >
                <Icon size={17} />
                <span>{ar ? item.ar : item.en}</span>
              </Link>
            );
          })}
        </nav>

        <div className="p-3 border-t border-[var(--border)] space-y-2 text-xs">
          {activeStore && (
            <div className="rounded-lg bg-[var(--surface-muted)] px-3 py-2 space-y-0.5">
              <div className="flex items-center gap-1.5 font-medium text-[var(--text)]">
                <RefreshCw size={12} className="text-emerald-600 shrink-0" />
                <span>{ar ? 'آخر مزامنة:' : 'Last sync:'}</span>
              </div>
              <p className="text-[11px] text-[var(--muted)]">
                {activeStore.last_synced_at
                  ? formatDateTime(activeStore.last_synced_at, activeStore.timezone, lang)
                  : ar
                    ? 'في انتظار أول مزامنة'
                    : 'Waiting for first sync'}
              </p>
            </div>
          )}

          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={toggleLang}
              className="flex-1 flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border)] py-1.5 hover:bg-[var(--surface-muted)] font-medium"
            >
              <Globe size={13} />
              <span>{ar ? 'English' : 'العربية'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="flex-1 flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border)] py-1.5 text-red-700 hover:bg-red-50 font-medium"
            >
              <LogOut size={13} />
              <span>{ar ? 'خروج' : 'Sign Out'}</span>
            </button>
          </div>

          {user?.email && (
            <p className="text-[11px] text-center text-[var(--muted)] truncate">{user.email}</p>
          )}
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 p-4 md:p-6">
        {loading ? (
          <div className="flex items-center justify-center py-24 text-sm text-[var(--muted)]">
            {ar ? 'جاري التحميل...' : 'Loading...'}
          </div>
        ) : !activeStore ? (
          <div className="max-w-xl mx-auto mt-12 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-3 shadow-sm">
            <h1 className="text-lg font-bold">
              {ar ? 'الحساب غير مرتبط بمحل بعد' : 'Account not linked to a store yet'}
            </h1>
            <p className="text-sm text-[var(--muted)]">
              {ar
                ? 'تم تسجيل الدخول بنجاح، لكن حسابك لا يمتلك صلاحية مشاهدة أي محل في جدول store_members بعد. اطلب من مسؤول النظام إضافة معرّف المستخدم التالي:'
                : 'You are signed in, but this user is not linked to any store in public.store_members yet. Ask your administrator to add this user ID:'}
            </p>
            <pre
              dir="ltr"
              className="rounded-lg bg-[var(--surface-muted)] p-3 text-xs font-mono overflow-x-auto"
            >
              {user?.id || '—'}
            </pre>
          </div>
        ) : (
          children
        )}
      </main>
    </div>
  );
}

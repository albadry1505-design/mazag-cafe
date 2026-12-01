'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Coffee, Eye, Globe, Loader2, Lock } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';

export default function LoginPage() {
  const router = useRouter();
  const [lang, setLang] = useState<'ar' | 'en'>('ar');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ar = lang === 'ar';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const supabase = createClient();
      const { error: signInErr } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (signInErr) {
        setError(signInErr.message);
        return;
      }
      router.push('/');
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      dir={ar ? 'rtl' : 'ltr'}
      className="min-h-screen flex items-center justify-center p-4 bg-[var(--bg)]"
    >
      <div className="w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 md:p-8 shadow-sm space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-[var(--brand-soft)] text-[var(--brand)] flex items-center justify-center">
              <Coffee size={24} />
            </div>
            <div>
              <h1 className="font-bold text-lg text-[var(--text)]">
                {ar ? 'كافيه مزاج — بوابة الإدارة' : 'Mazag Cafe — Management'}
              </h1>
              <p className="text-xs text-[var(--muted)] flex items-center gap-1">
                <Eye size={12} />
                {ar ? 'متابعة التقارير والتشغيل (قراءة فقط)' : 'Live Reports & Operations (Read-Only)'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setLang((p) => (p === 'ar' ? 'en' : 'ar'))}
            className="p-2 rounded-lg border border-[var(--border)] text-xs font-medium flex items-center gap-1 hover:bg-[var(--surface-muted)]"
          >
            <Globe size={14} />
            {ar ? 'EN' : 'AR'}
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div>
            <label className="block text-xs font-medium mb-1.5">
              {ar ? 'البريد الإلكتروني' : 'Email'}
            </label>
            <input
              type="email"
              required
              dir="ltr"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="manager@mazagcafe.com"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--brand)]/40"
            />
          </div>

          <div>
            <label className="block text-xs font-medium mb-1.5">
              {ar ? 'كلمة المرور' : 'Password'}
            </label>
            <input
              type="password"
              required
              dir="ltr"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--brand)]/40"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-lg bg-[var(--brand)] text-white py-2.5 text-sm font-semibold flex items-center justify-center gap-2 hover:opacity-95 disabled:opacity-60"
          >
            {loading ? <Loader2 size={16} className="animate-spin" /> : <Lock size={15} />}
            <span>{ar ? 'تسجيل الدخول' : 'Sign In'}</span>
          </button>
        </form>
      </div>
    </div>
  );
}

# Mazag Cafe Cloud Management Portal (Read-Only)

بوابة ويب مستقلة وخفيفة مخصصة لإدارة **كافيه مزاج** لمتابعة التقارير وحالة الطاولات والطلبات والورديات والمصروفات بصلاحية **قراءة فقط (Read-Only)** عبر Supabase.

## المتغيرات البيئية (Environment Variables)

انسخ `.env.example` إلى `.env.local` (أو أضفها في إعدادات Vercel / Netlify):

```env
NEXT_PUBLIC_SUPABASE_URL=https://<your-project>.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
```

> لا تضع أبداً `SUPABASE_SERVICE_ROLE_KEY` داخل هذا المشروع.

## إنشاء حساب للإدارة وربطه بالمحل

1. من لوحة **Supabase Dashboard ← Authentication ← Users ← Add user** أنشئ حساباً بالبريد الإلكتروني وكلمة المرور لمدير المحل.
2. انسخ الـ `User UID` الخاص بالحساب، ثم نفّذ الاستعلام التالي في **SQL Editor** لربطه بالمحل بصلاحية قراءة فقط (`viewer` أو `manager`):

```sql
INSERT INTO public.store_members (store_id, user_id, role)
VALUES ('<STORE_ID>', '<AUTH_USER_UUID>', 'viewer')
ON CONFLICT (store_id, user_id) DO NOTHING;
```

## التشغيل المحلي والنشر

```bash
npm install
npm run dev      # التشغيل محلياً على http://localhost:3010
npm run build    # بناء نسخة الإنتاج للنشر على Vercel / Netlify
```

## النشر على Netlify

1. إذا كنت ستربط المستودع الكامل بموقع Netlify:
   - **Base directory:** `cloud-portal`
   - وإذا كنت سترفع مجلد `cloud-portal` كمستودع مستقل: اترك **Base directory** فارغاً.
2. **Build command:** `npm run build`
3. **Publish directory:** `.next` (سيتم تفعيل `@netlify/plugin-nextjs` تلقائياً عبر `netlify.toml`).
4. أضف المتغيرات البيئية التالية في **Site configuration ← Environment variables**:
   - `NEXT_PUBLIC_SUPABASE_URL`
   - `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
5. بعد الحصول على رابط الموقع (`https://<site>.netlify.app`)، أضفه في لوحة تحكم **Supabase Dashboard ← Authentication ← URL Configuration** ضمن **Site URL** و**Redirect URLs**.

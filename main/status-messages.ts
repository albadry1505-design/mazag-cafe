export type StatusKey =
  | 'starting'
  | 'checking'
  | 'backingUp'
  | 'services'
  | 'welcome'
  | 'closing'
  | 'shutdownBackup'
  | 'saved';

export type StatusMessage = readonly [title: string, detail: string];
type StatusTable = Record<StatusKey, StatusMessage>;

const ar: StatusTable = {
  starting: ['جارٍ تشغيل كافيه مزاج', 'جارٍ تجهيز كل شيء…'],
  checking: ['جارٍ فحص بياناتك', 'جارٍ التحقق من قاعدة البيانات والحفاظ على سلامتها…'],
  backingUp: ['جارٍ النسخ الاحتياطي لبياناتك', 'جارٍ حفظ نسخة آمنة قبل البدء…'],
  services: ['جارٍ تشغيل الخدمات', 'اقتربنا من الانتهاء…'],
  welcome: ['مرحباً بك في كافيه مزاج', 'جارٍ فتح مساحة عملك…'],
  closing: ['جارٍ إغلاق كافيه مزاج', 'جارٍ حفظ بياناتك. يرجى عدم إيقاف تشغيل الكمبيوتر.'],
  shutdownBackup: ['جارٍ إنشاء نسخة احتياطية', 'يرجى عدم إيقاف تشغيل الكمبيوتر.'],
  saved: ['تم حفظ كل شيء', 'سيُغلق كافيه مزاج بعد لحظات.'],
};

const TABLES: Record<string, StatusTable> = {
  ar,
};

export const RTL_STATUS_LANGUAGES: ReadonlySet<string> = new Set(['ar']);

export const STATUS_LANGUAGES: readonly string[] = Object.keys(TABLES);

/** Maps a store language or OS locale tag to a language with messages. */
export function resolveStatusLanguage(tag: string | null | undefined): string {
  const normalized = String(tag ?? '')
    .toLowerCase()
    .replace('_', '-');
  if (TABLES[normalized]) return normalized;
  const base = normalized.split('-')[0];
  return TABLES[base] ? base : 'ar';
}

export function getStatusMessage(key: StatusKey, language: string): StatusMessage {
  return (TABLES[language] ?? ar)[key];
}

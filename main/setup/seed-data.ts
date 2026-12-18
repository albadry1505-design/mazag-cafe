import { randomBytes } from 'crypto';
import { getCountryCallingCode, type CountryCode } from 'libphonenumber-js';
import bcrypt from 'bcryptjs';
import { getDatabase, now } from '../db';
import { RegionalNotConfiguredError } from '../countries';
import { normalizeOptionalPhone } from '../lib/phone';

function dialCodeFor(country: string | undefined): string {
  if (!country) return '+1';
  try {
    return `+${getCountryCallingCode(country.toUpperCase() as CountryCode)}`;
  } catch {
    return '+1';
  }
}

function insertCategory(
  db: ReturnType<typeof getDatabase>,
  id: string,
  name: string,
  color: string,
  icon: string,
  sortOrder: number,
): void {
  db.prepare(`
    INSERT OR IGNORE INTO categories (id, name, color, icon, sort_order, is_active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 1, ?, ?)
  `).run(id, name, color, icon, sortOrder, now(), now());
}

function insertProduct(
  db: ReturnType<typeof getDatabase>,
  id: string,
  categoryId: string,
  name: string,
  price: number,
  sortOrder: number,
): void {
  db.prepare(`
    INSERT OR IGNORE INTO products (id, category_id, name, price, sort_order, is_active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 1, ?, ?)
  `).run(id, categoryId, name, price, sortOrder, now(), now());
}

function insertTable(
  db: ReturnType<typeof getDatabase>,
  id: string,
  number: string,
  capacity: number,
): void {
  db.prepare(`
    INSERT OR IGNORE INTO tables (id, number, capacity, status, created_at, updated_at)
    VALUES (?, ?, ?, 'available', ?, ?)
  `).run(id, number, capacity, now(), now());
}

function insertCustomer(
  db: ReturnType<typeof getDatabase>,
  id: string,
  name: string,
  rawPhone: string,
  fallbackDialCode: string,
  country = 'IN',
): void {
  const norm = normalizeOptionalPhone(rawPhone, country);
  const finalPhone = norm.valid && norm.e164 ? norm.e164 : rawPhone;
  const finalCountryCode = norm.valid && norm.countryCode ? norm.countryCode : fallbackDialCode;
  db.prepare(`
    INSERT OR IGNORE INTO customers (id, name, phone, country_code, is_active, created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, ?, ?)
  `).run(id, name, finalPhone, finalCountryCode, now(), now());
}

function insertStaffUser(
  db: ReturnType<typeof getDatabase>,
  id: string,
  name: string,
  email: string,
  role: string,
  password: string,
  isActive = 1,
): void {
  db.prepare(`
    INSERT OR IGNORE INTO users (id, name, email, password, role, is_active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, name, email, bcrypt.hashSync(password, 10), role, isActive, now(), now());
}

type SeedLanguage = 'ar';

/** Kept as an empty tuple for backwards compatibility with auth route re-exports. */
export const ENGLISH_IDENTICAL_SEED_LANGUAGES = [] as const;

function resolveSeedLanguage(_language?: string): SeedLanguage {
  return 'ar';
}

function seedExpressRestaurant(
  db: ReturnType<typeof getDatabase>,
  serviceModel: string,
  language?: string,
): void {
  const lang = resolveSeedLanguage(language);
  const labels: Record<SeedLanguage, [string, string, string, string]> = {
    ar: ['الأطعمة', 'المشروبات', 'وجبة', 'شاي'],
  };
  const [food, beverages, meal, tea] = labels[lang];
  const coffee = 'قهوة';
  const snack = 'وجبة خفيفة';
  insertCategory(db, 'cat-express-food', food, '#F97316', '🍽️', 1);
  insertCategory(db, 'cat-express-beverages', beverages, '#0EA5E9', '🥤', 2);
  insertProduct(db, 'prod-express-meal', 'cat-express-food', meal, 150, 1);
  insertProduct(db, 'prod-express-snack', 'cat-express-food', snack, 80, 2);
  insertProduct(db, 'prod-express-tea', 'cat-express-beverages', tea, 25, 1);
  insertProduct(db, 'prod-express-coffee', 'cat-express-beverages', coffee, 40, 2);

  if (serviceModel === 'finedine') {
    insertTable(db, 'tbl-express-1', 'T1', 4);
    insertTable(db, 'tbl-express-2', 'T2', 4);
    insertTable(db, 'tbl-express-3', 'T3', 6);
  }
}

function seedDemoRestaurant(
  db: ReturnType<typeof getDatabase>,
  serviceModel: string,
  language?: string,
  country?: string,
): void {
  resolveSeedLanguage(language);

  const cats = [
    ['cat-demo-starters', 'المقبلات', '#FF6B6B', '🍔', 1],
    ['cat-demo-main', 'الأطباق الرئيسية', '#4ECDC4', '🍛', 2],
    ['cat-demo-beverages', 'المشروبات', '#45B7D1', '🥤', 3],
    ['cat-demo-desserts', 'الحلويات', '#96CEB4', '🍰', 4],
  ] as const;
  for (const [id, name, color, icon, sort] of cats) insertCategory(db, id, name, color, icon, sort);

  const products = [
    ['prod-demo-paneer-tikka', 'cat-demo-starters', 'بانير تيكا', 250, 1],
    ['prod-demo-chicken-wings', 'cat-demo-starters', 'أجنحة الدجاج', 280, 2],
    ['prod-demo-butter-chicken', 'cat-demo-main', 'دجاج بالزبدة', 320, 1],
    ['prod-demo-dal-makhani', 'cat-demo-main', 'دال ماخاني', 220, 2],
    ['prod-demo-jeera-rice', 'cat-demo-main', 'أرز بالكمون', 150, 3],
    ['prod-demo-cola', 'cat-demo-beverages', 'كولا', 60, 1],
    ['prod-demo-lemon-soda', 'cat-demo-beverages', 'صودا الليمون', 70, 2],
    ['prod-demo-gulab-jamun', 'cat-demo-desserts', 'جولاب جامون', 80, 1],
  ] as const;
  for (const [id, categoryId, name, price, sort] of products)
    insertProduct(db, id, categoryId, name, price, sort);

  if (serviceModel === 'finedine') {
    const tableLabel = 'T';
    insertTable(db, 'tbl-demo-1', `${tableLabel}1`, 4);
    insertTable(db, 'tbl-demo-2', `${tableLabel}2`, 4);
    insertTable(db, 'tbl-demo-3', `${tableLabel}3`, 6);
    insertTable(db, 'tbl-demo-4', `${tableLabel}4`, 2);
  }

  // country is independent of UI language, but the demo profile needs a real
  // one to seed demo customers with a plausible phone number — the caller
  // (POST /setup/initialize) always supplies the owner's selected country.
  if (!country) throw new RegionalNotConfiguredError(country);
  const demoCountry = country;
  const dialCode = dialCodeFor(demoCountry);
  insertCustomer(db, 'cust-demo-1', 'علي حسن', '+966512345678', dialCode, demoCountry);
  insertCustomer(db, 'cust-demo-2', 'سارة أحمد', '+966512345679', dialCode, demoCountry);
  insertCustomer(db, 'cust-demo-3', 'مريم خالد', '+966512345670', dialCode, demoCountry);

  const managerName = 'مدير تجريبي';
  const cashierName = 'أمين صندوق تجريبي';
  const chefName = 'طاهٍ تجريبي';
  // Demo staff accounts are inactive with random passwords to prevent usable default credentials.
  insertStaffUser(
    db,
    'user-demo-manager',
    managerName,
    'manager@flo.local',
    'manager',
    randomBytes(32).toString('hex'),
    0,
  );
  insertStaffUser(
    db,
    'user-demo-cashier',
    cashierName,
    'cashier@flo.local',
    'cashier',
    randomBytes(32).toString('hex'),
    0,
  );
  insertStaffUser(
    db,
    'user-demo-chef',
    chefName,
    'chef@flo.local',
    'chef',
    randomBytes(32).toString('hex'),
    0,
  );
}

export function seedSetupProfile(
  db: ReturnType<typeof getDatabase>,
  profile: string,
  serviceModel: string,
  language?: string,
  country?: string,
): void {
  if (profile === 'express') {
    seedExpressRestaurant(db, serviceModel, language);
  } else if (profile === 'demo') {
    seedDemoRestaurant(db, serviceModel, language, country);
  }
}

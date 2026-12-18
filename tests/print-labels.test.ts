/**
 * Print label localization tests (#440, epic #438).
 *
 * The backend thermal renderers resolve receipt/KOT/test-page labels through
 * the generated derived view (`main/print/print-labels.generated.ts`) backed
 * by canonical locale messages. This suite asserts:
 *
 *   1. printLabel resolves Arabic (`ar`) labels and falls back to Arabic for
 *      unknown or empty languages (never raw keys).
 *   2. formatReceipt / formatKOT / buildTestPage honor the optional
 *      `language` parameter with Arabic as the default.
 *   3. Payment methods localize through pos.method* keys; unknown methods
 *      keep the capitalize fallback.
 *   4. Regeneration is byte-identical (drift check also runs separately via
 *      `node scripts/generate-print-labels.cjs --check`, wired into
 *      `npm run i18n:check` and `test:print-labels`).
 *
 * Run: npm run test:print-labels
 */

import { formatReceipt, formatKOT, buildTestPage, escPosToText } from '../main/printers/thermal';
import { printLabel, PRINT_LABEL_LANGUAGES } from '../main/print/print-labels.generated';
import { LANGUAGES } from '../frontend/src/lib/i18n/languages';
import {
  GENERIC_THERMAL_CAPABILITIES,
  type ThermalPrinterCapabilities,
} from '../shared/print/thermal-capabilities';
import { renderCompactReceiptViaDocument } from '../main/printers/document-compact';
import { renderClassicReceiptViaDocument } from '../main/printers/document-classic';

const ARABIC_CAPABILITIES: ThermalPrinterCapabilities = {
  ...GENERIC_THERMAL_CAPABILITIES,
  shaping: { arabic: true },
  representability: { scripts: ['ascii', 'arabic'] },
};

let passed = 0;
let failed = 0;
const failures: string[] = [];

function assert(label: string, cond: boolean, detail?: string) {
  if (cond) {
    console.log(`   ✓ ${label}`);
    passed++;
  } else {
    console.log(`   ✗ ${label}${detail ? ` — ${detail}` : ''}`);
    failed++;
    failures.push(label + (detail ? ` — ${detail}` : ''));
  }
}

function buildOrder(): any {
  return {
    order_number: 'ORD-LABELS-001',
    type: 'dine_in',
    created_at: '2026-08-21 18:42:00',
    table: { name: '7' },
    items: [
      {
        product_name: 'Espresso',
        quantity: 1,
        unit_price: 250,
        total: 250,
        addons: [],
        special_instructions: '',
      },
    ],
  };
}

function buildBill(): any {
  return {
    bill_number: 'INV-LABELS-001',
    subtotal: 250,
    discount_amount: 0,
    tax_amount: 0,
    service_charge: 0,
    delivery_charge: 0,
    total: 250,
    payment_details: [{ method: 'cash', amount: 250 }],
  };
}

function buildBusiness(extra: Record<string, unknown> = {}): any {
  return {
    name: 'Flo Label Cafe',
    address: '',
    phone: '',
    taxRegistrationNumber: '',
    currency_symbol: '$',
    country: 'SA',
    customer_name: '',
    customer_phone: '',
    points_earned: 0,
    points_redeemed: 0,
    points_balance: null,
    trim_decimals: false,
    show_name: true,
    show_address: true,
    show_phone: true,
    show_tax_id: false,
    show_tax_breakdown: false,
    show_table_number: true,
    show_customer_name: true,
    show_customer_phone: true,
    footer_note: '',
    ...extra,
  };
}

function run(): void {
  console.log('\n✅ Test 1: printLabel Arabic resolution and fallback');
  assert(
    'ar resolves grand total to Arabic',
    printLabel('ar', 'print.grandTotal') === 'المجموع',
  );
  assert(
    'unknown language falls back to Arabic',
    printLabel('xx', 'print.grandTotal') === printLabel('ar', 'print.grandTotal'),
  );
  assert(
    'empty language falls back to Arabic',
    printLabel('', 'receipt.billNumber') === printLabel('ar', 'receipt.billNumber'),
  );
  assert(
    'borrowed key resolves from its own namespace',
    printLabel('ar', 'pos.subtotal') === 'المجموع الفرعي',
  );

  const localeCodes = Object.keys(LANGUAGES);
  assert(
    'generated print locales derive from the canonical registry',
    JSON.stringify(PRINT_LABEL_LANGUAGES) === JSON.stringify(localeCodes),
  );
  assert('only Arabic is registered in PRINT_LABEL_LANGUAGES', JSON.stringify(localeCodes) === '["ar"]');
  for (const locale of localeCodes) {
    const totalLabel = printLabel(locale, 'print.grandTotal');
    assert(
      `${locale} resolves a runtime print concept`,
      totalLabel.length > 0 && totalLabel !== 'print.grandTotal',
    );
  }
  assert(
    'Arabic bill number label is invoice-specific',
    printLabel('ar', 'receipt.billNumber') === 'رقم الفاتورة',
  );
  assert(
    'Arabic phone label is readable on receipts',
    printLabel('ar', 'receipt.phone') === 'هاتف',
  );
  assert(
    'Arabic receipt rate is translated as price',
    printLabel('ar', 'receipt.rate') === 'السعر',
  );
  assert('Arabic print-test amount is localized', printLabel('ar', 'printTest.amt') === 'المبلغ');
  assert(
    'Arabic takeaway is distinct from delivery',
    printLabel('ar', 'pos.orderTypeTakeaway') === 'سفري' &&
      printLabel('ar', 'pos.orderTypeDelivery') === 'توصيل',
  );

  console.log('\n✅ Test 2: classic receipt honors Arabic default');
  {
    const text = escPosToText(
      formatReceipt(buildOrder(), buildBill(), buildBusiness(), 'classic', 48, false, false, undefined, [], true),
    );
    assert(
      'default language renders Arabic labels',
      text.includes(printLabel('ar', 'print.invoiceNumber')) &&
        text.includes(printLabel('ar', 'print.grandTotal')) &&
        text.includes(printLabel('ar', 'pos.subtotal')),
    );
    assert(
      'unknown language falls back to Arabic output',
      escPosToText(
        formatReceipt(
          buildOrder(),
          buildBill(),
          buildBusiness(),
          'classic',
          48,
          false,
          false,
          undefined,
          [],
          true,
          'xx',
        ),
      ).includes(printLabel('ar', 'print.invoiceNumber')),
    );
    for (const locale of localeCodes) {
      const localized = renderClassicReceiptViaDocument(
        buildOrder(),
        buildBill(),
        buildBusiness(),
        {
          columns: 48,
          language: locale,
          isReprint: false,
          useUnicode: false,
          arabicShaping: true,
          cutMode: 'full',
        },
      ).lines.join('\n');
      assert(
        `${locale} classic runtime matrix resolves grand total`,
        localized.includes(printLabel(locale, 'print.grandTotal')),
      );
    }
  }

  console.log('\n✅ Test 3: compact receipt honors Arabic default');
  {
    const text = escPosToText(
      formatReceipt(buildOrder(), buildBill(), buildBusiness(), 'compact', 48, false, false, undefined, [], true),
    );
    assert('default language uses Arabic bill number label', text.includes(printLabel('ar', 'receipt.billNumber')));
    const arResult = renderCompactReceiptViaDocument(buildOrder(), buildBill(), buildBusiness(), {
      columns: 48,
      language: 'ar',
      isReprint: false,
      useUnicode: false,
      arabicShaping: true,
      cutMode: 'full',
    });
    const arLines = arResult.lines.join('\n');
    assert('ar compact localizes bill number label', arLines.includes(printLabel('ar', 'receipt.billNumber')));
    assert('ar compact localizes item label', arLines.includes(printLabel('ar', 'receipt.item')));
  }

  console.log('\n✅ Test 4: KOT honors Arabic default');
  {
    const order = { ...buildOrder(), table: { name: '3' } };
    const text = escPosToText(
      formatKOT(order, order.items, 'Grill', 48, false, 'full', 'ar-SA', undefined, [], true),
    );
    assert('default KOT banner is Arabic', text.includes(printLabel('ar', 'print.kot.banner')));
    assert('default KOT type label is Arabic', text.includes(printLabel('ar', 'pos.orderTypeDineIn')));
  }

  console.log('\n✅ Test 5: test page honors Arabic default');
  {
    const buf80 = buildTestPage('80mm', 'full', 'ar', undefined, ARABIC_CAPABILITIES);
    const text80 = escPosToText(buf80);
    assert('ar test page title is Arabic', text80.includes(printLabel('ar', 'print.test.title')));
    assert(
      'ar test page reports columns',
      text80.includes(`${printLabel('ar', 'print.test.columns')}:`),
    );
    assert('technical ruler literal stays verbatim', /[1234567890]/.test(text80));
  }

  console.log('\n✅ Test 6: payment method resolution');
  {
    const bill = { ...buildBill(), payment_details: [{ method: 'card', amount: 250 }] };
    const arText = escPosToText(
      formatReceipt(
        buildOrder(),
        bill,
        buildBusiness(),
        'compact',
        48,
        false,
        false,
        undefined,
        [],
        true,
        'ar',
      ),
    );
    assert('card localizes in ar', arText.includes(printLabel('ar', 'pos.methodCard')));
    const voucherBill = { ...buildBill(), payment_details: [{ method: 'voucher', amount: 250 }] };
    const text = escPosToText(
      formatReceipt(buildOrder(), voucherBill, buildBusiness(), 'compact', 48, false, false, undefined, [], true),
    );
    assert('unknown method keeps capitalize fallback', text.includes('Voucher'));
  }

  console.log('\n✅ Test 7: drift check is line-ending deterministic');
  {
    const { normalizeEol, regenerate } = require('../scripts/generate-print-labels.cjs');
    assert('CRLF normalizes to LF', normalizeEol('a\r\nb\rc\n') === 'a\nb\nc\n');
    const committed = require('fs').readFileSync(
      require('path').join(__dirname, '..', 'main/print/print-labels.generated.ts'),
      'utf8',
    );
    const crlfCommitted = normalizeEol(committed).replace(/\n/g, '\r\n');
    assert(
      'CRLF-checked-out file matches regenerated content',
      normalizeEol(crlfCommitted) === regenerate(),
    );
  }

  console.log('\n' + '='.repeat(56));
  console.log(`Print label tests: ${passed} passed, ${failed} failed`);
  if (failures.length > 0) {
    console.log('Failures:');
    for (const f of failures) console.log(`  - ${f}`);
  }
  process.exit(failed === 0 ? 0 : 1);
}

if (require.main === module) {
  run();
}

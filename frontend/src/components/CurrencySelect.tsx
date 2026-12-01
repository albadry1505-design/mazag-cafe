'use client';

import { useMemo } from 'react';
import { getCurrencyDisplayName, listSupportedCurrencyCodes, POPULAR_CURRENCY_CODES } from '@shared/currencies';
import { ALLOWED_CURRENCY_CODES } from '@/lib/countries';

interface CurrencySelectProps {
  value: string;
  recommendedCurrency?: string;
  locale: string;
  onChange: (currency: string) => void;
  recommendedLabel: string;
  popularLabel: string;
  allLabel: string;
  allowedCurrencies?: readonly string[];
  placeholder?: string;
  className?: string;
  id?: string;
  ariaLabel?: string;
}

export function CurrencySelect({
  value,
  recommendedCurrency,
  locale,
  onChange,
  recommendedLabel,
  popularLabel,
  allLabel,
  allowedCurrencies = ALLOWED_CURRENCY_CODES,
  placeholder,
  className,
  id,
  ariaLabel,
}: CurrencySelectProps) {
  const allowedSet = useMemo(
    () => new Set(allowedCurrencies.map((code) => code.toUpperCase())),
    [allowedCurrencies],
  );

  const currencyNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const code of listSupportedCurrencyCodes()) {
      if (!allowedSet.has(code)) continue;
      names.set(code, getCurrencyDisplayName(code, locale));
    }
    for (const code of allowedSet) {
      if (!names.has(code)) {
        names.set(code, getCurrencyDisplayName(code, locale));
      }
    }
    return names;
  }, [allowedSet, locale]);

  const groups = useMemo(() => {
    const rawRecommended = String(recommendedCurrency || '').toUpperCase();
    const recommended = rawRecommended && allowedSet.has(rawRecommended) ? rawRecommended : '';
    const supported = new Set(currencyNames.keys());
    const nameOf = (code: string) => currencyNames.get(code) || getCurrencyDisplayName(code, locale);

    const popular = POPULAR_CURRENCY_CODES.filter((code) => code !== recommended && supported.has(code));
    const excluded = new Set([recommended, ...popular]);
    const all = [...supported]
      .filter((code) => !excluded.has(code))
      .sort((left, right) => nameOf(left).localeCompare(nameOf(right), locale, { sensitivity: 'base' }));
    return { recommended, popular, all, totalCount: supported.size };
  }, [allowedSet, currencyNames, locale, recommendedCurrency]);

  const optionLabel = (code: string, suffix?: string) => {
    const displayName = currencyNames.get(code) || getCurrencyDisplayName(code, locale);
    const label = `${code} — ${displayName}`;
    return suffix ? `${label} (${suffix})` : label;
  };

  const singleOptionOnly =
    groups.totalCount === 1 && groups.popular.length === 0 && groups.all.length === 0;
  const singleCode = groups.recommended || groups.all[0] || '';

  return (
    <select
      id={id}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className={className}
      aria-label={ariaLabel}
      dir="ltr"
    >
      {placeholder ? <option value="">{placeholder}</option> : null}
      {singleOptionOnly && singleCode ? (
        <option value={singleCode}>{optionLabel(singleCode)}</option>
      ) : (
        <>
          {groups.recommended ? (
            <optgroup label={recommendedLabel}>
              <option value={groups.recommended}>{optionLabel(groups.recommended, recommendedLabel)}</option>
            </optgroup>
          ) : null}
          {groups.popular.length > 0 ? (
            <optgroup label={popularLabel}>
              {groups.popular.map((code) => <option key={code} value={code}>{optionLabel(code)}</option>)}
            </optgroup>
          ) : null}
          {groups.all.length > 0 ? (
            <optgroup label={allLabel}>
              {groups.all.map((code) => <option key={code} value={code}>{optionLabel(code)}</option>)}
            </optgroup>
          ) : null}
        </>
      )}
    </select>
  );
}

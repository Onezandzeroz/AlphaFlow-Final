'use client';

/**
 * VATCodeSelect — a reusable dropdown for selecting Danish VAT codes.
 *
 * Viser alle tilgængelige momskoder fra Standardkontoplan 2026, grupperet
 * efter kategori (Salg indenlands, Salg til EU, Køb indenlands, etc.).
 *
 * Direction:
 *   - "output" → viser salgskoder (S-koder)
 *   - "input"  → viser købskoder (K-koder)
 *   - "all"    → viser begge grupper (til filtre / generel brug)
 *
 * Værdien er altid selve momskoden (f.eks. "K25"), og onValueChange
 * returnerer koden. Bagenden bruger koden til at poste til den korrekte
 * moms-konto med den korrekte sats.
 */

import {
  OUTPUT_VAT_CODES,
  INPUT_VAT_CODES,
  VAT_RATE_MAP,
  VAT_CODE_INFO,
  VAT_CATEGORY_LABELS_DA,
  VAT_CATEGORY_LABELS_EN,
  type VATCategory,
} from '@/lib/vat-codes';
import { useTranslation } from '@/lib/use-translation';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
} from '@/components/ui/select';

export type VATDirection = 'output' | 'input' | 'all';

interface VATCodeSelectProps {
  /** Currently selected VAT code (e.g. "K25", "S0"). */
  value: string;
  /** Called with the selected VAT code when the user picks one. */
  onValueChange: (code: string) => void;
  /** Which group of codes to show. Defaults to 'all'. */
  direction?: VATDirection;
  /** Disable the control (e.g. while loading). */
  disabled?: boolean;
  /** Extra classes for the trigger. */
  className?: string;
  /** Trigger classes; defaults to h-10 to match existing inputs. */
  triggerClassName?: string;
}

interface CodeEntry {
  code: string;
  rate: number;
  category: VATCategory;
  shortName: string;
  description: string;
}

export function VATCodeSelect({
  value,
  onValueChange,
  direction = 'all',
  disabled,
  className,
  triggerClassName = 'h-10 bg-white dark:bg-white/5',
}: VATCodeSelectProps) {
  const { language } = useTranslation();
  const isDa = language === 'da';
  const labels = isDa ? VAT_CATEGORY_LABELS_DA : VAT_CATEGORY_LABELS_EN;

  // Byg liste af kode-entries fra VAT_CODE_INFO
  const buildEntries = (codes: readonly string[]): CodeEntry[] => {
    return codes
      .map((code) => {
        const info = VAT_CODE_INFO[code];
        if (!info) return null;
        return {
          code: info.code,
          rate: info.rate,
          category: info.category,
          shortName: info.shortName,
          description: info.description,
        };
      })
      .filter((e): e is CodeEntry => e !== null);
  };

  const outputEntries = buildEntries(OUTPUT_VAT_CODES);
  const inputEntries = buildEntries(INPUT_VAT_CODES);

  // Gruppér entries efter kategori for overskuelighed
  const groupByCategory = (entries: CodeEntry[]): Array<{ category: VATCategory; codes: CodeEntry[] }> => {
    const groups = new Map<VATCategory, CodeEntry[]>();
    // Definér rækkefølge af kategorier
    const categoryOrder: VATCategory[] = [
      'salg_indenlands',
      'salg_eu',
      'salg_udland',
      'salg_oss',
      'salg_sarlig',
      'kob_indenlands',
      'kob_eu',
      'kob_udland',
      'kob_delvis',
    ];
    for (const cat of categoryOrder) {
      const codes = entries.filter((e) => e.category === cat);
      if (codes.length > 0) {
        groups.set(cat, codes);
      }
    }
    return Array.from(groups.entries()).map(([category, codes]) => ({ category, codes }));
  };

  const outputGroups = groupByCategory(outputEntries);
  const inputGroups = groupByCategory(inputEntries);

  // Trigger display
  const displayRate = VAT_RATE_MAP[value] ?? 0;
  const showCodeInTrigger = value && value !== 'NONE';

  // Render en gruppe af koder
  const renderGroup = (category: VATCategory, codes: CodeEntry[]) => (
    <SelectGroup key={category}>
      <SelectLabel className="text-xs font-semibold text-gray-500 dark:text-gray-400 px-2 py-1.5 select-none">
        {labels[category]}
      </SelectLabel>
      {codes.map((entry) => (
        <SelectItem key={entry.code} value={entry.code} className="py-2">
          <div className="flex items-center gap-2 w-full">
            <span className="inline-flex items-center justify-center min-w-[2.5rem] px-1.5 py-0.5 rounded text-[10px] font-bold tracking-wide bg-teal-50 text-teal-700 dark:bg-teal-900/30 dark:text-teal-300 border border-teal-200 dark:border-teal-800 shrink-0">
              {entry.code}
            </span>
            <span className="font-medium tabular-nums shrink-0">{entry.rate}%</span>
            <span className="text-gray-600 dark:text-gray-300 truncate">{entry.shortName}</span>
          </div>
        </SelectItem>
      ))}
    </SelectGroup>
  );

  // Tooltip-hjælpetekst for den valgte kode
  const selectedInfo = VAT_CODE_INFO[value];

  return (
    <Select
      value={value}
      onValueChange={(code) => onValueChange(code)}
      disabled={disabled}
    >
      <SelectTrigger className={`${triggerClassName} ${className || ''}`} title={selectedInfo?.description}>
        {showCodeInTrigger ? (
          <span className="flex items-center gap-1.5 font-medium tabular-nums">
            <span className="inline-flex items-center justify-center min-w-[1.75rem] px-1 py-0.5 rounded text-[9px] font-bold tracking-wide bg-teal-50 text-teal-700 dark:bg-teal-900/30 dark:text-teal-300 border border-teal-200 dark:border-teal-800 leading-none">
              {value}
            </span>
            {displayRate}%
          </span>
        ) : (
          <span className="font-medium tabular-nums">{displayRate}%</span>
        )}
      </SelectTrigger>
      <SelectContent className="bg-white dark:bg-[#1a1f1e] dark:border-[#232740] max-h-96 overflow-y-auto min-w-[20rem]">
        {direction === 'output' && outputGroups.map((g) => renderGroup(g.category, g.codes))}
        {direction === 'input' && inputGroups.map((g) => renderGroup(g.category, g.codes))}
        {direction === 'all' && (
          <>
            {outputGroups.map((g) => renderGroup(g.category, g.codes))}
            {inputGroups.map((g) => renderGroup(g.category, g.codes))}
          </>
        )}
      </SelectContent>
    </Select>
  );
}

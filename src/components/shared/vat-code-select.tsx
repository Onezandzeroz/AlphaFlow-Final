'use client';

/**
 * VATCodeSelect — a reusable dropdown for selecting Danish VAT codes.
 *
 * Viser alle tilgængelige momskoder, grupperet efter kategori (Salg
 * indenlands, Salg til EU, Køb indenlands, etc.) PLUS virksomhedens egne
 * (brugerdefinerede) momskoder fra CustomVatCode-tabellen.
 *
 * H5/H6 fix (Erhvervsstyrelsen kolonne H, Bilag 1, 3, a/b): "Kan ikke vælge
 * nyoprettet købsmoms K23 / salgsmoms S07 — det skal selvfølgelig være muligt
 * at vælge alle købs-/salgsmoms ved oprettelse." Tidligere viste dropdown'en
 * KUN de indbyggede koder, så nyoprettede custom koder var umulige at vælge.
 * Nu indlæses /api/vat-codes/custom og vises i gruppen "Egne momskoder",
 * filtreret efter retning (input/output) som de indbyggede.
 *
 * Direction:
 *   - "output" → viser salgskoder (S-koder)
 *   - "input"  → viser købskoder (K-koder)
 *   - "all"    → viser begge grupper (til filtre / generel brug)
 *
 * Værdien er altid selve momskoden (f.eks. "K25" eller en custom kode som
 * "K23"). Custom koder resolves backend (vat-resolve.ts) til intern enum-kode
 * ved bogføring, mens den custom sats bruges til momsbeløbsberegningen.
 * Brug `onVatCodeResolved` hvis forælderen skal kende den EFFKTIVE sats
 * (custom satser findes ikke i den statiske VAT_RATE_MAP).
 */

import { useEffect, useState } from 'react';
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

/** Custom momskode-shape som /api/vat-codes/custom returnerer. */
export interface CustomVatCodeEntry {
  id: string;
  code: string;
  name: string;
  rate: number;
  direction: string; // "output" | "input"
  standardVatCode: string | null;
  description: string | null;
  isActive: boolean;
}

interface VATCodeSelectProps {
  /** Currently selected VAT code (e.g. "K25", "S0" — or a custom code). */
  value: string;
  /** Called with the selected VAT code when the user picks one. */
  onValueChange: (code: string) => void;
  /**
   * Hvis angivet, kaldes den SAMTIDIG med onValueChange med den effektive
   * sats + custom-status. Nødvendigt fordi custom koder ikke findes i den
   * statiske VAT_RATE_MAP (f.eks. en 5%-kode eller 20%-leasingbilkode).
   */
  onVatCodeResolved?: (entry: { code: string; rate: number; isCustom: boolean; name?: string }) => void;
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
  isCustom?: boolean;
}

// ─── Custom code cache (module-level — en request pr. session, ikke pr. række) ──
let customCodesCache: CustomVatCodeEntry[] | null = null;
let customCodesPromise: Promise<CustomVatCodeEntry[]> | null = null;

function fetchCustomVatCodes(): Promise<CustomVatCodeEntry[]> {
  if (customCodesCache) return Promise.resolve(customCodesCache);
  if (!customCodesPromise) {
    customCodesPromise = fetch('/api/vat-codes/custom')
      .then((res) => (res.ok ? res.json() : { customVatCodes: [] }))
      .then((data) => {
        customCodesCache = (data.customVatCodes || []) as CustomVatCodeEntry[];
        return customCodesCache;
      })
      .catch(() => {
        customCodesCache = [];
        return customCodesCache;
      })
      .finally(() => {
        customCodesPromise = null;
      });
  }
  return customCodesPromise;
}

/** Ryd cachen (kald efter oprettelse/redigering/sletning af custom momskoder). */
export function invalidateCustomVatCodeCache() {
  customCodesCache = null;
  customCodesPromise = null;
}

/**
 * Indlæs virksomhedens custom momskoder (cached — delt med VATCodeSelect).
 * Bruges af formularer der skal beregne momsbeløb med den EFFKTIVE sats
 * (custom satser findes ikke i den statiske VAT_RATE_MAP).
 */
export async function loadCustomVatCodes(): Promise<CustomVatCodeEntry[]> {
  return fetchCustomVatCodes();
}

/** Kategori for custom koder i dropdown'en. */
const CUSTOM_CATEGORY_DA = 'Egne momskoder';
const CUSTOM_CATEGORY_EN = 'Custom VAT codes';

export function VATCodeSelect({
  value,
  onValueChange,
  onVatCodeResolved,
  direction = 'all',
  disabled,
  className,
  triggerClassName = 'h-10 bg-white dark:bg-white/5',
}: VATCodeSelectProps) {
  const { language } = useTranslation();
  const isDa = language === 'da';
  const labels = isDa ? VAT_CATEGORY_LABELS_DA : VAT_CATEGORY_LABELS_EN;
  const [customCodes, setCustomCodes] = useState<CustomVatCodeEntry[]>(customCodesCache ?? []);

  // Indlæs virksomhedens custom momskoder (cached på module-niveau).
  useEffect(() => {
    let cancelled = false;
    fetchCustomVatCodes().then((codes) => {
      if (!cancelled) setCustomCodes(codes);
    });
    return () => {
      cancelled = true;
    };
  }, []);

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

  // H5/H6 fix: virksomhedens egne momskoder — filtreret efter retning + aktiv.
  const customEntries: CodeEntry[] = customCodes
    .filter((c) => c.isActive)
    .filter((c) => (direction === 'all' ? true : c.direction === direction))
    .map((c) => ({
      code: c.code,
      rate: c.rate,
      // Custom koder renderes i egen gruppe — kategorien bruges ikke til gruppering.
      category: (direction === 'input' ? 'kob_indenlands' : 'salg_indenlands') as VATCategory,
      shortName: c.name,
      description: c.description || `${c.name} (${c.rate}%)${c.standardVatCode ? ` — standard ${c.standardVatCode}` : ''}`,
      isCustom: true,
    }));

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
      const codes = entries.filter((e) => e.category === cat && !e.isCustom);
      if (codes.length > 0) {
        groups.set(cat, codes);
      }
    }
    return Array.from(groups.entries()).map(([category, codes]) => ({ category, codes }));
  };

  const outputGroups = groupByCategory(outputEntries);
  const inputGroups = groupByCategory(inputEntries);

  // Trigger display — custom koder har deres egen sats (VAT_RATE_MAP kender dem ikke)
  const selectedCustom = customEntries.find((e) => e.code === value);
  const displayRate = selectedCustom ? selectedCustom.rate : (VAT_RATE_MAP[value] ?? 0);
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

  // Render egne (custom) momskoder — med stamp så de skilles fra de indbyggede
  const renderCustomGroup = () => {
    if (customEntries.length === 0) return null;
    return (
      <SelectGroup key="__custom__">
        <SelectLabel className="text-xs font-semibold text-violet-500 dark:text-violet-400 px-2 py-1.5 select-none">
          {isDa ? CUSTOM_CATEGORY_DA : CUSTOM_CATEGORY_EN}
        </SelectLabel>
        {customEntries.map((entry) => (
          <SelectItem key={entry.code} value={entry.code} className="py-2">
            <div className="flex items-center gap-2 w-full">
              <span className="inline-flex items-center justify-center min-w-[2.5rem] px-1.5 py-0.5 rounded text-[10px] font-bold tracking-wide bg-violet-50 text-violet-700 dark:bg-violet-900/30 dark:text-violet-300 border border-violet-200 dark:border-violet-800 shrink-0">
                {entry.code}
              </span>
              <span className="font-medium tabular-nums shrink-0">{entry.rate}%</span>
              <span className="text-gray-600 dark:text-gray-300 truncate">{entry.shortName}</span>
            </div>
          </SelectItem>
        ))}
      </SelectGroup>
    );
  };

  // Tooltip-hjælpetekst for den valgte kode
  const selectedInfo = VAT_CODE_INFO[value];
  const tooltipText = selectedCustom
    ? selectedCustom.description
    : selectedInfo?.description;

  const handleChange = (code: string) => {
    onValueChange(code);
    if (onVatCodeResolved) {
      const custom = customEntries.find((e) => e.code === code);
      if (custom) {
        onVatCodeResolved({ code, rate: custom.rate, isCustom: true, name: custom.shortName });
      } else {
        onVatCodeResolved({ code, rate: VAT_RATE_MAP[code] ?? 0, isCustom: false });
      }
    }
  };

  return (
    <Select
      value={value}
      onValueChange={handleChange}
      disabled={disabled}
    >
      <SelectTrigger className={`${triggerClassName} ${className || ''}`} title={tooltipText}>
        {showCodeInTrigger ? (
          <span className="flex items-center gap-1.5 font-medium tabular-nums">
            <span
              className={`inline-flex items-center justify-center min-w-[1.75rem] px-1 py-0.5 rounded text-[9px] font-bold tracking-wide leading-none border ${
                selectedCustom
                  ? 'bg-violet-50 text-violet-700 dark:bg-violet-900/30 dark:text-violet-300 border-violet-200 dark:border-violet-800'
                  : 'bg-teal-50 text-teal-700 dark:bg-teal-900/30 dark:text-teal-300 border-teal-200 dark:border-teal-800'
              }`}
            >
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
        {renderCustomGroup()}
      </SelectContent>
    </Select>
  );
}

/**
 * GET /api/journal-entries/verify-numbering
 *
 * Auditor endpoint: tjekker om bilagsnumrene er fortløbende uden huller for
 * den aktive tenant. Påkrævet af Bogføringsloven §14 + BEK 97 Bilag 2,
 * række 11 — "fortløbende, entydig bilagsnummerering".
 *
 * Forskellig fra /api/journal-entries/verify-integrity (som verificerer
 * hash-chain integritet — at bilag ikke er blevet tamperet med). Denne
 * route verificerer SEKVENS-integritet — at der ikke er huller i numrene.
 *
 * ─── Continuous, never-resetting sequence (Bogføringsloven §14) ────────
 * VoucherNumber er ÉN kontinuerlig, uendelig nummerserie der løber for
 * hele tenantens levetid — den genstartes IKKE ved kalenderårsskifte
 * eller regnskabsårsafslutning (jf. src/lib/voucher-number.ts og Bilag-04
 * §2.5). Sekvens-tjekket er derfor GLOBALT (på tværs af alle år), ikke
 * per-år. Dette opfylder BEK 97 Bilag 2, række 11's krav om at
 * transaktionsnummeret "skal være kontinuerligt og løbe uendeligt".
 *
 * Hvor huller kan opstå:
 *   - En transaction der inkrementerer sekvensen (nextJournalSequence) men
 *     ruller tilbage før bilaget oprettes. PostgreSQL increment er ikke
 *     transactional for sequences i praksis — rollback "forbruger" nummeret.
 *   - Manuel DB-manipulation (sjældent, men muligt)
 *   - Fremtidige kodefejl
 *
 * Response (200):
 *   {
 *     report: {
 *       totalChecked: number,           // antal POSTED bilag undersøgt
 *       minSeq: number,                 // laveste sekvens (f.eks. 1)
 *       maxSeq: number,                 // højeste sekvens (f.eks. 42)
 *       expectedCount: number,          // maxSeq - minSeq + 1
 *       gaps: Array<{                 // huller i serien (GLOBALT)
 *         fromSeq: number,
 *         toSeq: number,
 *         count: number               // toSeq - fromSeq + 1
 *       }>,
 *       duplicates: Array<{            // sjældent — samme nummer brugt 2+ gange
 *         voucherNumber: string,
 *         count: number
 *       }>,
 *       outOfOrder: Array<{           // bilag der er bogført "efter" et lavere nummer
 *         voucherNumber: string,
 *         date: string,
 *         expectedAfter: string
 *       }>,
 *       totalGaps: number,
 *       totalDuplicates: number,
 *       totalOutOfOrder: number,
 *       yearDistribution: Array<{ year: number, count: number }>,  // kun informativt
 *     },
 *     verifiedAt: string,
 *     companyId: string
 *   }
 *
 * RBAC: DATA_READ (VIEWER+, ACCOUNTANT, ADMIN, OWNER, AUDITOR). SuperDev
 * oversight tilladt (read-only verification på tværs af tenants).
 *
 * Rate-limited til 2/min per user — gap-detection er en tung query der
 * loader alle POSTED entries for tenanten.
 */

import { NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rate-limit';
import { db } from '@/lib/db';
import { logger } from '@/lib/logger';
import { tenantFilter, Permission } from '@/lib/rbac';
import { withGuard } from '@/lib/route-guard';
import { auditLog, requestMetadata } from '@/lib/audit';

interface VoucherGap {
  fromSeq: number;
  toSeq: number;
  count: number;
}

interface VoucherDuplicate {
  voucherNumber: string;
  count: number;
}

interface OutOfOrderEntry {
  voucherNumber: string;
  date: string;
  expectedAfter: string;
}

interface YearDistribution {
  year: number;
  count: number;
}

interface NumberingReport {
  totalChecked: number;
  minSeq: number;
  maxSeq: number;
  expectedCount: number;
  gaps: VoucherGap[];
  duplicates: VoucherDuplicate[];
  outOfOrder: OutOfOrderEntry[];
  totalGaps: number;
  totalDuplicates: number;
  totalOutOfOrder: number;
  yearDistribution: YearDistribution[];
}

/**
 * Parse a voucher number into its integer sequence value.
 *
 * Supports TWO formats:
 *   1. Legacy: "BIL-2026-0042" → seq 42 (year is IGNORED — the sequence
 *      is global and continuous across years, so only the seq matters
 *      for gap detection)
 *   2. Current: "42"             → seq 42
 *
 * Returns null if the format doesn't match either pattern.
 */
function parseVoucherSeq(voucherNumber: string): number | null {
  // Try legacy format first: "PREFIX-YYYY-NNNN"
  const legacyMatch = voucherNumber.match(/^.+-(\d{4})-(\d+)$/);
  if (legacyMatch) {
    return parseInt(legacyMatch[2], 10);
  }
  // Current format: just a number "42"
  if (/^\d+$/.test(voucherNumber)) {
    return parseInt(voucherNumber, 10);
  }
  return null;
}

/**
 * Detect gaps in a sorted sequence of numbers.
 * Returns array of {fromSeq, toSeq, count} for each gap found.
 *
 * Example: [1, 2, 4, 5, 8] → [{fromSeq: 3, toSeq: 3, count: 1}, {fromSeq: 6, toSeq: 7, count: 2}]
 */
function detectGaps(sortedSeqs: number[]): VoucherGap[] {
  const gaps: VoucherGap[] = [];
  for (let i = 1; i < sortedSeqs.length; i++) {
    const prev = sortedSeqs[i - 1];
    const curr = sortedSeqs[i];
    if (curr > prev + 1) {
      const fromSeq = prev + 1;
      const toSeq = curr - 1;
      gaps.push({ fromSeq, toSeq, count: toSeq - fromSeq + 1 });
    }
  }
  return gaps;
}

export const GET = withGuard(
  {
    auth: true,
    requireCompany: true,
    permissions: [Permission.DATA_READ],
  },
  async (request, ctx) => {
    try {
      // Rate limit: 2/min per user.
      const rlKey = `verify-numbering:${ctx.id}`;
      const rl = rateLimit(rlKey, {
        maxRequests: 2,
        windowMs: 60 * 1000,
        message: 'Too many numbering verification requests. Please try again later.',
      });
      if (!rl.allowed) {
        return NextResponse.json(
          {
            error:
              'For mange anmodninger om nummereringsverifikation. Prøv igen senere. / Too many numbering verification requests.',
            retryAfter: rl.resetAt,
          },
          {
            status: 429,
            headers: {
              'Retry-After': String(
                Math.ceil((rl.resetAt - Date.now()) / 1000),
              ),
            },
          },
        );
      }

      // ── Load all POSTED entries with voucherNumber for this tenant ──
      // Sorted by createdAt (booking sequence) — not by voucherNumber.
      // This lets us detect both gaps AND out-of-order assignment.
      const entries = await db.journalEntry.findMany({
        where: {
          ...tenantFilter(ctx),
          status: 'POSTED',
          voucherNumber: { not: null },
          cancelled: false,
        },
        select: {
          id: true,
          voucherNumber: true,
          date: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'asc' },
      });

      // ── Parse seq + derive booking year (for informational distribution) ──
      const parsed: Array<{
        id: string;
        voucherNumber: string;
        seq: number;
        date: Date;
        createdAt: Date;
      }> = [];
      const yearCounts = new Map<number, number>();
      let unparseableCount = 0;

      for (const entry of entries) {
        const seq = parseVoucherSeq(entry.voucherNumber!);
        if (seq === null) {
          unparseableCount++;
          logger.warn('[VERIFY-NUMBERING] Unparseable voucherNumber', {
            entryId: entry.id,
            voucherNumber: entry.voucherNumber,
          });
          continue;
        }
        parsed.push({
          id: entry.id,
          voucherNumber: entry.voucherNumber!,
          seq,
          date: entry.date,
          createdAt: entry.createdAt,
        });
        // Year is derived from the entry's booking date — purely
        // informational, NOT used for sequence grouping (the sequence is
        // global and continuous across years).
        const entryYear = entry.date ? new Date(entry.date).getFullYear() : new Date().getFullYear();
        yearCounts.set(entryYear, (yearCounts.get(entryYear) ?? 0) + 1);
      }

      // ── GLOBAL duplicate detection (across all years) ──
      const counts = new Map<string, number>();
      for (const e of parsed) {
        counts.set(e.voucherNumber, (counts.get(e.voucherNumber) ?? 0) + 1);
      }
      const duplicates: VoucherDuplicate[] = [];
      for (const [voucherNumber, count] of counts) {
        if (count > 1) {
          duplicates.push({ voucherNumber, count });
        }
      }

      // ── GLOBAL gap detection (across all years) ──
      // Sort by seq ascending; the sequence must be continuous from min to max.
      const seqs = parsed.map((e) => e.seq).sort((a, b) => a - b);
      const minSeq = seqs.length > 0 ? seqs[0] : 0;
      const maxSeq = seqs.length > 0 ? seqs[seqs.length - 1] : 0;
      const expectedCount = seqs.length > 0 ? maxSeq - minSeq + 1 : 0;
      const gaps = detectGaps(seqs);

      // ── GLOBAL out-of-order detection ──
      // Walk entries in createdAt order; if an entry's seq is LOWER than a
      // seq already seen, it was assigned out of booking order. This can
      // happen if transactions commit out-of-order due to concurrency, or
      // if backdated entries get a newer seq.
      const outOfOrder: OutOfOrderEntry[] = [];
      let maxSeqSoFar = 0;
      for (const e of parsed) {
        // parsed is sorted by createdAt asc (matches the query orderBy)
        if (e.seq < maxSeqSoFar) {
          outOfOrder.push({
            voucherNumber: e.voucherNumber,
            date: e.date.toISOString(),
            expectedAfter: String(maxSeqSoFar),
          });
        }
        if (e.seq > maxSeqSoFar) {
          maxSeqSoFar = e.seq;
        }
      }

      const yearDistribution: YearDistribution[] = [...yearCounts.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([year, count]) => ({ year, count }));

      const report: NumberingReport = {
        totalChecked: parsed.length,
        minSeq,
        maxSeq,
        expectedCount,
        gaps,
        duplicates,
        outOfOrder,
        totalGaps: gaps.reduce((sum, g) => sum + g.count, 0),
        totalDuplicates: duplicates.length,
        totalOutOfOrder: outOfOrder.length,
        yearDistribution,
      };

      // Audit log the verification
      await auditLog({
        action: 'OVERSIGHT',
        entityType: 'JournalEntry',
        entityId: 'verify-numbering',
        userId: ctx.id,
        companyId: ctx.activeCompanyId,
        changes: {},
        metadata: {
          source: 'verify-numbering',
          endpoint: '/api/journal-entries/verify-numbering',
          totalChecked: parsed.length,
          minSeq,
          maxSeq,
          totalGaps: report.totalGaps,
          totalDuplicates: report.totalDuplicates,
          totalOutOfOrder: report.totalOutOfOrder,
          unparseableCount,
        },
        ...requestMetadata(request),
      });

      logger.info('[VERIFY-NUMBERING] Completed', {
        companyId: ctx.activeCompanyId,
        totalChecked: parsed.length,
        minSeq,
        maxSeq,
        totalGaps: report.totalGaps,
        totalDuplicates: report.totalDuplicates,
        totalOutOfOrder: report.totalOutOfOrder,
        unparseableCount,
      });

      return NextResponse.json({
        report,
        verifiedAt: new Date().toISOString(),
        companyId: ctx.activeCompanyId,
        unparseableCount,
      });
    } catch (error) {
      logger.error('[VERIFY-NUMBERING] Failed:', error);
      return NextResponse.json(
        { error: 'Kunne ikke verificere bilagsnummerering' },
        { status: 500 },
      );
    }
  },
);

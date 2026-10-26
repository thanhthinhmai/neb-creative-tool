import { and, eq, sql } from 'drizzle-orm';
import { db } from './index';
import { brands, creditLedger } from './schema';
import type { PgTransaction } from 'drizzle-orm/pg-core';
import { billingEnabled } from '../domain/billing';

/**
 * Serialise everything that spends against one brand.
 *
 * Postgres refuses FOR UPDATE on an aggregate, so the balance itself cannot be
 * locked. Locking the brand ROW instead gives the same guarantee and a simpler
 * one: two concurrent confirmations for the same brand queue behind each other,
 * so they cannot both pass a balance check against the same starting figure.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function lockedBalance(tx: PgTransaction<any, any, any>, brandId: string): Promise<number> {
  await tx.select({ id: brands.id }).from(brands).where(eq(brands.id, brandId)).for('update');
  const [row] = await tx
    .select({ total: sql<string>`coalesce(sum(${creditLedger.delta}), 0)` })
    .from(creditLedger)
    .where(eq(creditLedger.brandId, brandId));
  return Number(row?.total ?? 0);
}

/**
 * Credits live in an append-only ledger. There is no balance column anywhere,
 * and there must never be one: a balance is a projection, and a lost update on
 * a mutable balance is a customer generating video you never charged for.
 *
 * Lifecycle of a run's money:
 *
 *   hold    written the instant the user confirms the estimate, BEFORE any
 *           vendor call. This is the gate — if the hold cannot be written,
 *           nothing generates.
 *   settle  written when the run finishes, for what it actually consumed.
 *   release written alongside settle, returning the unused part of the hold.
 *
 * A crashed run therefore leaves a hold, not a silent overspend, and a sweeper
 * can release stale holds without ever having to guess.
 */

export { billingEnabled };

export class InsufficientCredits extends Error {
  constructor(
    readonly available: number,
    readonly required: number,
  ) {
    super(`Insufficient credits: need ${required.toFixed(2)}, have ${available.toFixed(2)}`);
    this.name = 'InsufficientCredits';
  }
}

/** Sum of every ledger row. Holds are negative, so this is spendable balance. */
export async function balance(brandId: string): Promise<number> {
  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${creditLedger.delta}), 0)` })
    .from(creditLedger)
    .where(eq(creditLedger.brandId, brandId));
  return Math.round(Number(row?.total ?? 0) * 100) / 100;
}

/**
 * Reserve credits. Returns the hold's ledger id.
 *
 * The balance check and the insert run in one transaction with the brand's
 * ledger rows locked, so two runs confirmed at the same moment cannot both
 * pass a check against the same balance.
 */
export async function hold(args: {
  brandId: string;
  amount: number;
  runId: string;
  reason: string;
}): Promise<string> {
  if (!billingEnabled()) return 'billing-off';
  return db.transaction(async (tx) => {
    const available = await lockedBalance(tx, args.brandId);
    if (available < args.amount) {
      throw new InsufficientCredits(available, args.amount);
    }

    const [inserted] = await tx
      .insert(creditLedger)
      .values({
        brandId: args.brandId,
        delta: -args.amount,
        kind: 'hold',
        reason: args.reason,
        runId: args.runId,
      })
      .returning({ id: creditLedger.id });

    return inserted.id;
  });
}

/**
 * How much is currently held for one run, from the ledger.
 *
 * This is the only acceptable source for that figure. The first version of
 * settle() took it as a parameter and the orchestrator passed the QUOTE, while
 * the hold had been written for quote x (1 + buffer) — so every run silently
 * over-charged by the buffer and every failed run leaked it. Reading the
 * ledger makes that class of bug unrepresentable.
 */
export async function heldForRun(runId: string): Promise<number> {
  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${creditLedger.delta}), 0)` })
    .from(creditLedger)
    .where(and(eq(creditLedger.runId, runId), eq(creditLedger.kind, 'hold')));
  return Math.abs(Math.round(Number(row?.total ?? 0) * 100) / 100);
}

/** Close out a run: charge what it actually used and give back the rest. */
export async function settle(args: {
  brandId: string;
  runId: string;
  actualAmount: number;
  reason: string;
}): Promise<void> {
  if (!billingEnabled()) return;
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ total: sql<string>`coalesce(sum(${creditLedger.delta}), 0)` })
      .from(creditLedger)
      .where(and(eq(creditLedger.runId, args.runId), eq(creditLedger.kind, 'hold')));
    const held = Math.abs(Math.round(Number(row?.total ?? 0) * 100) / 100);
    const refund = Math.round((held - args.actualAmount) * 100) / 100;

    await tx.insert(creditLedger).values({
      brandId: args.brandId,
      delta: 0,
      kind: 'settle',
      reason: `${args.reason} (used ${args.actualAmount.toFixed(2)} of ${held.toFixed(2)} held)`,
      runId: args.runId,
    });
    if (refund !== 0) {
      await tx.insert(creditLedger).values({
        brandId: args.brandId,
        delta: refund,
        kind: 'release',
        reason: refund > 0 ? 'unused hold returned' : 'hold topped up to actual',
        runId: args.runId,
      });
    }
  });
}

/**
 * Give back the whole hold — a cancelled run, or one that failed before it
 * generated anything. Amount comes from the ledger, never from the caller.
 */
export async function release(args: {
  brandId: string;
  runId: string;
  reason: string;
}): Promise<void> {
  if (!billingEnabled()) return;
  const amount = await heldForRun(args.runId);
  if (amount === 0) return;
  await db.insert(creditLedger).values({
    brandId: args.brandId,
    delta: amount,
    kind: 'release',
    reason: args.reason,
    runId: args.runId,
  });
}

/**
 * Immediate charge for a single editor operation (re-roll, new clip).
 * Unlike a run these are short and cheap, so they are charged outright rather
 * than held — but still checked against the balance under a lock.
 */
export async function spend(args: {
  brandId: string;
  amount: number;
  reason: string;
  runId?: string;
  segmentId?: string;
}): Promise<void> {
  if (!billingEnabled()) return;
  await db.transaction(async (tx) => {
    const available = await lockedBalance(tx, args.brandId);
    if (available < args.amount) throw new InsufficientCredits(available, args.amount);

    await tx.insert(creditLedger).values({
      brandId: args.brandId,
      delta: -args.amount,
      kind: 'spend',
      reason: args.reason,
      runId: args.runId ?? null,
      segmentId: args.segmentId ?? null,
    });
  });
}

export async function grant(args: {
  brandId: string;
  amount: number;
  reason: string;
}): Promise<void> {
  if (!billingEnabled()) return;
  await db.insert(creditLedger).values({
    brandId: args.brandId,
    delta: args.amount,
    kind: 'grant',
    reason: args.reason,
  });
}

/** Total held but never settled — what a stale-hold sweeper would reclaim. */
export async function openHolds(brandId: string): Promise<number> {
  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${creditLedger.delta}), 0)` })
    .from(creditLedger)
    .where(and(eq(creditLedger.brandId, brandId), eq(creditLedger.kind, 'hold')));
  return Math.abs(Math.round(Number(row?.total ?? 0) * 100) / 100);
}

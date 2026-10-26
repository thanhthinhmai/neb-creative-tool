/**
 * Whether anything is actually charged. OFF by default.
 *
 * This is an internal tool: the company pays the vendors directly and nobody
 * holds a credit balance, so charging would only put a balance check between an
 * employee and their work. Every money-moving function in lib/db/credits.ts
 * returns without touching the ledger while this is off — one switch, rather
 * than an `if` at each of the places that charge.
 *
 * Costs are still COMPUTED either way (the quote, the editor's per-operation
 * figures, a run's measured planner cost), because the vendor bill is real
 * whether or not anyone is invoiced for it. Set BILLING=on to charge again.
 *
 * Lives outside lib/db so the price sheet can report it without pulling a
 * database pool into everything that prices something. Read per call, not at
 * import, so a test can turn it on for its own run.
 */
export function billingEnabled(): boolean {
  return process.env.BILLING === 'on';
}

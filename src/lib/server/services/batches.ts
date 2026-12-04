import "server-only";
import { Decimal } from "@/lib/money";
import { reconcile, type BatchResult } from "@/lib/reconcile/engine";
import { UNCATEGORISED } from "@/lib/reconcile/categorize";
import { prisma } from "../db";
import { loadReferenceData, snapshotReference } from "../reference";
import { getSetting, toValidationSettings } from "../settings";
import { audit, type Actor } from "../audit";
import { invoiceToDomain, toDb, toDbOrNull, txnToDomain } from "../convert";
import { canonicalJson, resultHash } from "@/lib/reconcile/fingerprint";

export interface RunBatchInput {
  name: string;
  periodFrom: string;
  periodTo: string;
  supplierIds: string[];
  siteIds: string[];
  previousId?: string;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;

function shiftDate(d: string, days: number): string {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
}

const jsonSafe = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (x instanceof Decimal ? x.toFixed() : x)));

type BatchParams = Pick<RunBatchInput, "periodFrom" | "periodTo" | "supplierIds" | "siteIds">;

/** Load everything the engine needs from the database and run it. */
async function computeBatch(input: BatchParams) {

  const validation = await getSetting("validation");
  const settings = toValidationSettings(validation);
  const reference = await loadReferenceData();

  // Transactions in the period plus a margin of days used only as diagnostic context.
  const margin = settings.diagnosticDays + 1;
  const txRows = await prisma.fuelTransaction.findMany({
    where: { businessDate: { gte: shiftDate(input.periodFrom, -margin), lte: shiftDate(input.periodTo, margin) } },
    include: { importFile: { select: { originalName: true } } },
  });
  // Also pull rows whose ALTERNATIVE date falls in the period (date-field diagnostics).
  const altRows = await prisma.fuelTransaction.findMany({
    where: { altBusinessDate: { gte: input.periodFrom, lte: input.periodTo }, id: { notIn: txRows.map((t) => t.id) } },
    include: { importFile: { select: { originalName: true } } },
  });
  const invRows = await prisma.invoice.findMany({
    where: { reviewStatus: "CONFIRMED", date: { gte: input.periodFrom, lte: input.periodTo } },
    include: { lines: true, importFile: { select: { originalName: true } } },
  });
  const pendingInvoices = await prisma.invoice.count({ where: { reviewStatus: "PENDING", date: { gte: input.periodFrom, lte: input.periodTo } } });

  const coverage = await prisma.fuelTransaction.groupBy({ by: ["profileCode"], _min: { businessDate: true }, _max: { businessDate: true } });
  const transactions = [...txRows, ...altRows].map(txnToDomain);
  const invoices = invRows.map(invoiceToDomain);
  const engineInput = {
    period: { from: input.periodFrom, to: input.periodTo },
    scope: { supplierIds: input.supplierIds, siteIds: input.siteIds },
    transactions,
    invoices,
    reference,
    settings,
  };
  const result: BatchResult = reconcile(engineInput);
  return { validation, reference, txRows, altRows, invRows, pendingInvoices, coverage, transactions, invoices, engineInput, result };
}

export async function runBatch(input: RunBatchInput, actor: Actor): Promise<string> {
  if (!ISO.test(input.periodFrom) || !ISO.test(input.periodTo)) throw new Error("Dates must be YYYY-MM-DD");
  if (input.periodFrom > input.periodTo) throw new Error("The period start is after the period end");
  const { validation, reference, txRows, altRows, invRows, pendingInvoices, coverage, transactions, invoices, engineInput, result } = await computeBatch(input);

  // Self-check 1: the same inputs in a different order must give exactly the same result.
  const hash = resultHash(result);
  const reversed = reconcile({ ...engineInput, transactions: [...engineInput.transactions].reverse(), invoices: [...engineInput.invoices].reverse() });
  if (resultHash(reversed) !== hash) {
    result.integrity.failures.push("Running the same data in a different order gave a different result; the result cannot be trusted");
    result.integrity.ok = false;
  }

  const supplierName = new Map(reference.suppliers.map((s) => [s.id, s.name]));
  const siteName = new Map(reference.sites.map((s) => [s.id, s.name]));
  const accountName = new Map(reference.accounts.map((a) => [a.id, a.name]));
  const usedTxnIds = new Set<string>([...result.matches.flatMap((m) => m.transactionIds), ...result.excluded.map((e) => e.transactionId), ...result.exceptions.filter((e) => e.holdsRecords).flatMap((e) => e.transactionIds ?? [])]);
  const fileIds = new Set<string>([...txRows, ...altRows].filter((t) => usedTxnIds.has(t.id)).map((t) => t.importFileId));
  for (const i of invRows) if (i.importFileId) fileIds.add(i.importFileId);
  const files = await prisma.importFile.findMany({ where: { id: { in: [...fileIds] } }, select: { id: true, originalName: true, sha256: true, kind: true, uploadedAt: true } });

  let version = 1;
  if (input.previousId) {
    const prev = await prisma.validationBatch.findUniqueOrThrow({ where: { id: input.previousId } });
    version = prev.version + 1;
  }

  const batch = await prisma.$transaction(
    async (tx) => {
      const b = await tx.validationBatch.create({
        data: {
          name: input.name,
          periodFrom: input.periodFrom,
          periodTo: input.periodTo,
          scope: { supplierIds: input.supplierIds, siteIds: input.siteIds },
          version,
          previousId: input.previousId ?? null,
          settingsSnapshot: validation as object,
          referenceSnapshot: snapshotReference(reference) as object,
          inputSummary: {
            files,
            transactionsLoaded: transactions.length,
            confirmedInvoices: invoices.length,
            pendingInvoicesInPeriod: pendingInvoices,
            transactionCoverage: coverage.map((c) => ({ profileCode: c.profileCode, from: c._min.businessDate, to: c._max.businessDate })),
          },
          totals: jsonSafe(result.totals),
          integrity: result.integrity,
          integrityOk: result.integrity.ok,
          resultHash: hash,
          runById: actor.id,
          runBy: actor.username,
        },
      });
      if (result.matches.length) {
        await tx.batchMatch.createMany({
          data: result.matches.map((m, i) => ({
            batchId: b.id,
            sortOrder: i,
            key: m.key,
            businessDate: m.businessDate,
            supplierId: m.supplierId,
            supplierName: supplierName.get(m.supplierId) ?? m.supplierId,
            siteId: m.siteId,
            siteName: siteName.get(m.siteId) ?? m.siteId,
            accountId: m.accountId,
            accountName: accountName.get(m.accountId) ?? m.accountId,
            status: m.status,
            issues: m.issues,
            transactionCount: m.transactionCount,
            transactionLitres: toDb(m.transactionLitres),
            transactionUnitPrice: toDbOrNull(m.transactionUnitPrice),
            transactionAmountSum: toDb(m.transactionAmountSum),
            expectedAmount: toDbOrNull(m.expectedAmount),
            amountDecimals: m.amountDecimals,
            invoiceId: m.invoiceId,
            invoiceNumber: m.invoiceNumber,
            invoiceLineId: m.invoiceLineId,
            invoiceQuantity: toDbOrNull(m.invoiceQuantity),
            invoiceUnitPrice: toDbOrNull(m.invoiceUnitPrice),
            invoiceDiscountPercent: toDbOrNull(m.invoiceDiscountPercent),
            invoiceExclTotal: toDbOrNull(m.invoiceExclTotal),
            invoiceInclTotal: toDbOrNull(m.invoiceInclTotal),
            contractPrice: toDbOrNull(m.contractPrice),
            litreVariance: toDbOrNull(m.litreVariance),
            amountVariance: toDbOrNull(m.amountVariance),
            categorySplit: jsonSafe(m.categorySplit),
            diagnostics: jsonSafe(m.diagnostics),
          })),
        });
      }
      const bt: { batchId: string; transactionId: string; matchKey: string | null; categoryId: string | null; bucket: string; note: string | null }[] = [];
      for (const m of result.matches) for (const id of m.transactionIds) bt.push({ batchId: b.id, transactionId: id, matchKey: m.key, categoryId: result.transactionCategories[id] ?? null, bucket: "MATCH", note: null });
      for (const e of result.excluded) bt.push({ batchId: b.id, transactionId: e.transactionId, matchKey: null, categoryId: null, bucket: "EXCLUDED", note: e.reason });
      for (const e of result.exceptions) if (e.holdsRecords) for (const id of e.transactionIds ?? []) bt.push({ batchId: b.id, transactionId: id, matchKey: null, categoryId: null, bucket: "EXCEPTION", note: e.code });
      if (bt.length) await tx.batchTransaction.createMany({ data: bt });
      // Every group that is not an exact match must be reviewed (with a note) before approval.
      const reviewItems = result.matches
        .filter((m) => m.status !== "MATCHED")
        .map((m) => {
          const where = `${siteName.get(m.siteId)} / ${accountName.get(m.accountId)} / ${m.businessDate}`;
          const detail =
            m.status === "UNINVOICED"
              ? `${m.transactionLitres.toFixed(2)} L (${m.transactionCount} transactions) with no invoice`
              : m.status === "NO_TRANSACTIONS"
                ? `invoice ${m.invoiceNumber} for ${m.invoiceQuantity!.toFixed(2)} L has no transactions`
                : `invoice ${m.invoiceNumber}: ${m.issues.join(", ")} (litres ${m.litreVariance?.toFixed(2) ?? "-"}, amount ${m.amountVariance?.toFixed(m.amountDecimals) ?? "-"})`;
          return {
            code: `MATCH_${m.status}`,
            severity: "ERROR",
            message: `${where}: ${detail}`,
            transactionIds: [] as string[],
            invoiceId: m.invoiceId,
            invoiceLineIds: [] as string[],
            matchKey: m.key,
            holdsRecords: false,
          };
        });
      if (reviewItems.length) await tx.batchException.createMany({ data: reviewItems.map((r) => ({ ...r, batchId: b.id })) });
      if (result.exceptions.length) {
        await tx.batchException.createMany({
          data: result.exceptions.map((e) => ({
            batchId: b.id,
            code: e.code,
            severity: e.severity,
            message: e.message,
            transactionIds: e.transactionIds ?? [],
            invoiceId: e.invoiceId ?? null,
            invoiceLineIds: e.invoiceLineIds ?? [],
            matchKey: e.matchKey ?? null,
            holdsRecords: e.holdsRecords,
          })),
        });
      }
      if (input.previousId) {
        await tx.validationBatch.updateMany({ where: { id: input.previousId, status: "IN_REVIEW" }, data: { status: "SUPERSEDED" } });
      }
      return b;
    },
    { timeout: 120_000 },
  );

  // Self-check 2: what was saved must equal what was calculated.
  const saveFailures = await verifyStored(batch.id, result);
  if (saveFailures.length) {
    result.integrity.failures.push(...saveFailures);
    result.integrity.ok = false;
    await prisma.validationBatch.update({ where: { id: batch.id }, data: { integrity: result.integrity, integrityOk: false } });
  }

  await audit(actor, "BATCH_RUN", "ValidationBatch", batch.id, {
    number: batch.number,
    period: `${input.periodFrom}..${input.periodTo}`,
    version,
    integrityOk: result.integrity.ok,
    matched: result.totals.matched,
    variances: result.totals.variances,
    exceptions: result.exceptions.length,
  });
  return batch.id;
}

/** Read a saved batch back and compare it, field by field, with the engine result. */
async function verifyStored(batchId: string, result: BatchResult): Promise<string[]> {
  const failures: string[] = [];
  const b = await prisma.validationBatch.findUniqueOrThrow({
    where: { id: batchId },
    include: { matches: { orderBy: { sortOrder: "asc" } }, transactions: true, exceptions: true },
  });
  if (canonicalJson(b.totals) !== canonicalJson(result.totals)) failures.push("Saved totals differ from the calculated totals");
  if (b.matches.length !== result.matches.length) failures.push(`Saved ${b.matches.length} groups but calculated ${result.matches.length}`);
  const decFields = ["transactionLitres", "transactionUnitPrice", "transactionAmountSum", "expectedAmount", "invoiceQuantity", "invoiceUnitPrice", "invoiceDiscountPercent", "invoiceExclTotal", "invoiceInclTotal", "contractPrice", "litreVariance", "amountVariance"] as const;
  result.matches.forEach((m, i) => {
    const row = b.matches[i];
    if (!row) return;
    const bad: string[] = [];
    if (row.key !== m.key || row.status !== m.status || row.transactionCount !== m.transactionCount || row.invoiceLineId !== m.invoiceLineId) bad.push("identity/status");
    for (const f of decFields) {
      const want = m[f];
      const got = row[f];
      const same = want === null ? got === null : got !== null && new Decimal(got.toString()).eq(want);
      if (!same) bad.push(`${f} (saved ${got?.toString() ?? "empty"}, calculated ${want?.toFixed() ?? "empty"})`);
    }
    if (canonicalJson(row.categorySplit) !== canonicalJson(m.categorySplit)) bad.push("fuel split");
    if (bad.length) failures.push(`Group ${m.key} was not saved exactly: ${bad.join(", ")}`);
  });
  const placed = new Map(b.transactions.map((t) => [t.transactionId, t]));
  let expectedRows = 0;
  for (const m of result.matches) {
    for (const id of m.transactionIds) {
      expectedRows++;
      const t = placed.get(id);
      if (!t || t.matchKey !== m.key || t.categoryId !== (result.transactionCategories[id] ?? null)) failures.push(`Transaction ${id} was not saved in group ${m.key} / its category`);
    }
  }
  expectedRows += result.excluded.length + result.exceptions.filter((e) => e.holdsRecords).reduce((n, e) => n + (e.transactionIds?.length ?? 0), 0);
  if (b.transactions.length !== expectedRows) failures.push(`Saved ${b.transactions.length} transaction placements but calculated ${expectedRows}`);
  const reviewItems = result.matches.filter((m) => m.status !== "MATCHED").length;
  if (b.exceptions.length !== result.exceptions.length + reviewItems) failures.push(`Saved ${b.exceptions.length} exceptions but calculated ${result.exceptions.length + reviewItems}`);
  return failures;
}

export async function rerunBatch(id: string, actor: Actor): Promise<string> {
  const b = await prisma.validationBatch.findUniqueOrThrow({ where: { id } });
  if (b.status === "SUPERSEDED") throw new Error("This version is superseded: re-run the latest version");
  const newer = await prisma.validationBatch.findFirst({ where: { previousId: id, status: "IN_REVIEW" } });
  if (newer) throw new Error(`Version ${newer.version} of this batch is already in review: re-run that one`);
  const scope = b.scope as { supplierIds: string[]; siteIds: string[] };
  return runBatch({ name: b.name, periodFrom: b.periodFrom, periodTo: b.periodTo, supplierIds: scope.supplierIds ?? [], siteIds: scope.siteIds ?? [], previousId: b.id }, actor);
}

export async function resolveException(id: string, resolution: "ACCEPTED" | "FIXED" | "OPEN", note: string, actor: Actor) {
  const e = await prisma.batchException.findUniqueOrThrow({ where: { id }, include: { batch: true } });
  if (e.batch.status !== "IN_REVIEW") throw new Error("This batch is no longer in review");
  if (resolution !== "OPEN" && !note.trim()) throw new Error("A note is required to resolve an exception");
  if (resolution !== "OPEN" && e.code === "UNCATEGORISED_TRANSACTION")
    throw new Error("Uncategorised fuel cannot be accepted: add a category rule under Reference data > Fuel split, then re-run the batch");
  await prisma.batchException.update({
    where: { id },
    data: resolution === "OPEN"
      ? { resolution, resolutionNote: null, resolvedById: null, resolvedBy: null, resolvedAt: null }
      : { resolution, resolutionNote: note, resolvedById: actor.id, resolvedBy: actor.username, resolvedAt: new Date() },
  });
  await audit(actor, "EXCEPTION_" + resolution, "BatchException", id, { batch: e.batch.number, code: e.code, note });
}

export interface ApprovalCheck {
  canApprove: boolean;
  reasons: string[];
}

export async function approvalCheck(batchId: string, actor: Actor): Promise<ApprovalCheck> {
  const b = await prisma.validationBatch.findUniqueOrThrow({ where: { id: batchId } });
  const { allowSelfApproval } = await getSetting("validation");
  const reasons: string[] = [];
  if (b.status !== "IN_REVIEW") reasons.push(`The batch is ${b.status.toLowerCase().replace("_", " ")}`);
  if (!b.integrityOk) reasons.push("The integrity check failed: the result is not complete or consistent");
  const openErrors = await prisma.batchException.count({ where: { batchId, severity: "ERROR", resolution: "OPEN" } });
  const split = ((b.totals as { categorySplit?: { categoryId: string; transactionCount: number }[] } | null)?.categorySplit ?? []);
  const uncategorised = split.find((s) => s.categoryId === UNCATEGORISED)?.transactionCount ?? 0;
  if (uncategorised) reasons.push(`${uncategorised} transaction(s) match no fuel category rule (Uncategorised)`);
  if (openErrors) reasons.push(`${openErrors} error item(s) still need a resolution note (exceptions and unmatched invoices/fuel)`);
  if (b.status === "IN_REVIEW") {
    // Self-check 3: recalculate from today's data. Any difference means the inputs or rules changed after the run.
    const scope = b.scope as { supplierIds?: string[]; siteIds?: string[] };
    const now = await computeBatch({ periodFrom: b.periodFrom, periodTo: b.periodTo, supplierIds: scope.supplierIds ?? [], siteIds: scope.siteIds ?? [] });
    if (!b.resultHash || resultHash(now.result) !== b.resultHash) {
      reasons.push("The data or rules changed after this batch ran (for example an invoice was confirmed, re-opened or replaced, transactions were imported, or a rule or setting was edited): re-run the batch");
    }
    if (now.pendingInvoices) reasons.push(`${now.pendingInvoices} invoice(s) dated in this period are still pending review: confirm or reject them, then re-run`);
    if ((await getSetting("ocr")).crossCheckEnabled) {
      const checking = await prisma.invoice.count({ where: { reviewStatus: "CONFIRMED", crossCheckStatus: "PENDING", date: { gte: b.periodFrom, lte: b.periodTo } } });
      if (checking) reasons.push(`The independent AI read is still running for ${checking} invoice(s) in this period`);
    }
  }
  if (b.status === "IN_REVIEW") {
    // Approved figures must never count the same fuel twice (reports add approved batches together).
    const overlap = await approvedOverlap(batchId);
    if (overlap.length) reasons.push(`Batch ${overlap.map((n) => "#" + n).join(", ")} is already approved for some of the same days, sites and transactions: re-run that batch instead of approving a second one`);
  }
  if (!allowSelfApproval && b.runById === actor.id) reasons.push("You ran this batch; another user must approve it (self-approval is disabled)");
  return { canApprove: reasons.length === 0, reasons };
}

/** Earlier versions of a batch (the re-run chain), newest first. */
async function predecessors(batchId: string): Promise<{ id: string; number: number; status: string }[]> {
  const out: { id: string; number: number; status: string }[] = [];
  let cur = await prisma.validationBatch.findUnique({ where: { id: batchId }, select: { previousId: true } });
  while (cur?.previousId && !out.some((o) => o.id === cur!.previousId)) {
    const prev = await prisma.validationBatch.findUnique({ where: { id: cur.previousId }, select: { id: true, number: true, status: true, previousId: true } });
    if (!prev) break;
    out.push(prev);
    cur = prev;
  }
  return out;
}

/** Numbers of approved batches (other than this batch's own earlier versions) sharing a group or transaction with it. */
async function approvedOverlap(batchId: string): Promise<number[]> {
  const own = new Set([batchId, ...(await predecessors(batchId)).map((p) => p.id)]);
  const [keys, txIds] = await Promise.all([
    prisma.batchMatch.findMany({ where: { batchId }, select: { key: true } }),
    prisma.batchTransaction.findMany({ where: { batchId }, select: { transactionId: true } }),
  ]);
  const approved = { status: "APPROVED" as const, id: { notIn: [...own] } };
  const [m, t] = await Promise.all([
    prisma.batchMatch.findMany({ where: { key: { in: keys.map((k) => k.key) }, batch: approved }, select: { batch: { select: { number: true } } }, distinct: ["batchId"] }),
    prisma.batchTransaction.findMany({ where: { transactionId: { in: txIds.map((x) => x.transactionId) }, batch: approved }, select: { batch: { select: { number: true } } }, distinct: ["batchId"] }),
  ]);
  return [...new Set([...m, ...t].map((x) => x.batch.number))].sort((a, b) => a - b);
}

export async function approveBatch(batchId: string, note: string, actor: Actor) {
  const check = await approvalCheck(batchId, actor);
  if (!check.canApprove) throw new Error("Cannot approve: " + check.reasons.join("; "));
  // A re-run replaces its approved earlier version, so only one version's figures count.
  const replaced = (await predecessors(batchId)).filter((p) => p.status === "APPROVED");
  await prisma.$transaction([
    prisma.validationBatch.update({
      where: { id: batchId, status: "IN_REVIEW" },
      data: { status: "APPROVED", approvedById: actor.id, approvedBy: actor.username, approvedAt: new Date(), approvalNote: note || null },
    }),
    prisma.validationBatch.updateMany({ where: { id: { in: replaced.map((r) => r.id) }, status: "APPROVED" }, data: { status: "SUPERSEDED" } }),
  ]);
  await audit(actor, "BATCH_APPROVED", "ValidationBatch", batchId, { note, replacesApproved: replaced.map((r) => r.number) });
}

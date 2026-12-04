import "server-only";
import ExcelJS from "exceljs";
import { Decimal, sum } from "@/lib/money";
import { UNCATEGORISED, UNCATEGORISED_NAME } from "@/lib/reconcile/categorize";
import { prisma } from "../db";

type SplitRow = { categoryId: string; transactionCount: number; litres: string; amount: string };

export const LITRES = "#,##0.00";
export const MONEY2 = '"R"#,##0.00;[Red]-"R"#,##0.00';
const MONEY4 = '"R"#,##0.0000;[Red]-"R"#,##0.0000';
const PRICE = '"R"#,##0.00##';

/** Decimal string -> number for the spreadsheet cell (display only; all sums are computed exactly). */
export const n = (v: { toString(): string } | null | undefined): number | null => (v == null ? null : Number(v.toString()));

export function header(ws: ExcelJS.Worksheet, cols: { header: string; key: string; width: number; fmt?: string }[]) {
  ws.columns = cols.map((c) => ({ header: c.header, key: c.key, width: c.width, style: c.fmt ? { numFmt: c.fmt } : {} }));
  const row = ws.getRow(1);
  row.font = { bold: true, color: { argb: "FFFFFFFF" } };
  row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F3A5F" } };
  row.alignment = { vertical: "middle", wrapText: true };
  row.height = 30;
  ws.views = [{ state: "frozen", ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
}

const STATUS_FILL: Record<string, string> = {
  MATCHED: "FFDFF5E3",
  UNINVOICED: "FFFFF1D6",
  NO_TRANSACTIONS: "FFFFF1D6",
};

export async function buildBatchWorkbook(batchId: string): Promise<{ buffer: Buffer; fileName: string }> {
  const batch = await prisma.validationBatch.findUniqueOrThrow({
    where: { id: batchId },
    include: { matches: { orderBy: { sortOrder: "asc" } }, exceptions: { orderBy: [{ severity: "asc" }, { code: "asc" }] } },
  });
  const categories = await prisma.fuelCategory.findMany({ orderBy: { sortOrder: "asc" } });
  const ref = batch.referenceSnapshot as { categories?: { id: string; name: string }[] };
  const catList = ref.categories?.length ? ref.categories : categories.map((c) => ({ id: c.id, name: c.name }));
  const catName = new Map([...catList.map((c) => [c.id, c.name] as const), [UNCATEGORISED, UNCATEGORISED_NAME] as const]);
  const totals = batch.totals as Record<string, unknown> & { categorySplit: SplitRow[] };
  const summary = batch.inputSummary as { files: { originalName: string; sha256: string; kind: string }[]; pendingInvoicesInPeriod: number };

  const wb = new ExcelJS.Workbook();
  wb.creator = "JBM Fuel Validator";
  wb.created = new Date();

  /* ---------------- Summary ---------------- */
  const ws = wb.addWorksheet("Summary");
  ws.columns = [{ width: 34 }, { width: 28 }, { width: 22 }, { width: 22 }];
  ws.addRow([`Fuel validation batch #${batch.number} (v${batch.version})`]).font = { bold: true, size: 14 };
  ws.addRow([batch.name]);
  ws.addRow([]);
  const kv = (k: string, v: unknown, fmt?: string) => {
    const r = ws.addRow([k, v as ExcelJS.CellValue]);
    r.getCell(1).font = { bold: true };
    if (fmt) r.getCell(2).numFmt = fmt;
  };
  kv("Period", `${batch.periodFrom} to ${batch.periodTo}`);
  kv("Status", batch.status);
  kv("Run by", `${batch.runBy} at ${batch.runAt.toLocaleString("en-ZA")}`);
  kv("Approved by", batch.approvedBy ? `${batch.approvedBy} at ${batch.approvedAt!.toLocaleString("en-ZA")}` : "Not approved");
  if (batch.approvalNote) kv("Approval note", batch.approvalNote);
  kv("Integrity check", batch.integrityOk ? "PASSED: every transaction and invoice line accounted for exactly once; totals tie to detail" : "FAILED");
  if (summary.pendingInvoicesInPeriod) kv("Invoices still pending review in period", summary.pendingInvoicesInPeriod);
  ws.addRow([]);
  ws.addRow(["Totals"]).font = { bold: true, size: 12 };
  kv("Invoices", totals.invoicesInScope);
  kv("Groups matched exactly", totals.matched);
  kv("Groups with variances", totals.variances);
  kv("Fuel with no invoice (groups)", totals.uninvoiced);
  kv("Invoices with no transactions", totals.noTransactions);
  kv("Transactions in scope", totals.transactionsInScope);
  kv("Transactions excluded", totals.transactionsExcluded);
  kv("Transactions unmapped", totals.transactionsUnmapped);
  kv("Transaction litres", n(totals.transactionLitres as string), LITRES);
  kv("Invoiced litres", n(totals.invoicedQuantity as string), LITRES);
  kv("Net litre variance (invoiced - transactions)", n(totals.netLitreVariance as string), LITRES);
  kv("Expected amount (transactions x price)", n(totals.expectedAmount as string), MONEY4);
  kv("Invoiced amount (excl.)", n(totals.invoicedExclTotal as string), MONEY4);
  kv("Invoiced amount (incl.)", n(totals.invoicedInclTotal as string), MONEY4);
  kv("Net amount variance (invoiced - expected)", n(totals.netAmountVariance as string), MONEY4);
  ws.addRow([]);
  ws.addRow(["Fuel split"]).font = { bold: true, size: 12 };
  const sh = ws.addRow(["Category", "Litres", "Amount", "Transactions"]);
  sh.font = { bold: true };
  for (const s of totals.categorySplit) {
    const r = ws.addRow([catName.get(s.categoryId) ?? s.categoryId, n(s.litres), n(s.amount), s.transactionCount]);
    r.getCell(2).numFmt = LITRES;
    r.getCell(3).numFmt = MONEY4;
  }
  const splitL = sum(totals.categorySplit.map((s) => new Decimal(s.litres)));
  const splitA = sum(totals.categorySplit.map((s) => new Decimal(s.amount)));
  const tr = ws.addRow(["Total", n(splitL), n(splitA), totals.categorySplit.reduce((a, s) => a + s.transactionCount, 0)]);
  tr.font = { bold: true };
  tr.getCell(2).numFmt = LITRES;
  tr.getCell(3).numFmt = MONEY4;
  ws.addRow([]);
  ws.addRow(["Source files"]).font = { bold: true, size: 12 };
  ws.addRow(["File", "Type", "SHA-256"]).font = { bold: true };
  for (const f of summary.files) ws.addRow([f.originalName, f.kind, f.sha256]);
  ws.addRow([]);
  ws.addRow(["Settings used"]).font = { bold: true, size: 12 };
  for (const [k, v] of Object.entries(batch.settingsSnapshot as Record<string, unknown>)) ws.addRow([k, String(v)]);

  /* ---------------- Invoice reconciliation ---------------- */
  const rec = wb.addWorksheet("Invoice Reconciliation");
  const splitCols = catList.flatMap((c) => [
    { header: `${c.name} L`, key: `L_${c.id}`, width: 13, fmt: LITRES },
    { header: `${c.name} R`, key: `A_${c.id}`, width: 15, fmt: MONEY4 },
  ]);
  header(rec, [
    { header: "Date", key: "date", width: 11 },
    { header: "Supplier", key: "supplier", width: 22 },
    { header: "Site", key: "site", width: 20 },
    { header: "Account", key: "account", width: 22 },
    { header: "Status", key: "status", width: 17 },
    { header: "Issues", key: "issues", width: 14 },
    { header: "Invoice", key: "invoice", width: 13 },
    { header: "Invoiced L", key: "invQty", width: 13, fmt: LITRES },
    { header: "Transaction L", key: "txnL", width: 13, fmt: LITRES },
    { header: "Litre variance", key: "varL", width: 12, fmt: LITRES },
    { header: "Invoice price", key: "invPrice", width: 11, fmt: PRICE },
    { header: "Pump price", key: "txnPrice", width: 11, fmt: PRICE },
    { header: "Contract price", key: "contract", width: 11, fmt: PRICE },
    { header: "Invoiced R (excl.)", key: "invAmt", width: 16, fmt: MONEY4 },
    { header: "Expected R", key: "expAmt", width: 16, fmt: MONEY4 },
    { header: "Amount variance", key: "varA", width: 14, fmt: MONEY4 },
    { header: "Txn count", key: "count", width: 8 },
    { header: "Sum of row amounts R", key: "rowSum", width: 16, fmt: MONEY2 },
    ...splitCols,
    { header: "Diagnostics", key: "diag", width: 80 },
  ]);
  for (const m of batch.matches) {
    const split = m.categorySplit as SplitRow[];
    const row: Record<string, unknown> = {
      date: m.businessDate,
      supplier: m.supplierName,
      site: m.siteName,
      account: m.accountName,
      status: m.status,
      issues: m.issues.join(", "),
      invoice: m.invoiceNumber,
      invQty: n(m.invoiceQuantity),
      txnL: m.transactionCount ? n(m.transactionLitres) : null,
      varL: n(m.litreVariance),
      invPrice: n(m.invoiceUnitPrice),
      txnPrice: n(m.transactionUnitPrice),
      contract: n(m.contractPrice),
      invAmt: n(m.invoiceExclTotal),
      expAmt: n(m.expectedAmount),
      varA: n(m.amountVariance),
      count: m.transactionCount,
      rowSum: m.transactionCount ? n(m.transactionAmountSum) : null,
      diag: (m.diagnostics as { message: string }[]).map((d) => d.message).join("\n"),
    };
    for (const s of split) {
      row[`L_${s.categoryId}`] = n(s.litres);
      row[`A_${s.categoryId}`] = n(s.amount);
    }
    const r = rec.addRow(row);
    const fill = STATUS_FILL[m.status] ?? "FFFADBD8";
    r.getCell("status").fill = { type: "pattern", pattern: "solid", fgColor: { argb: fill } };
  }
  // Exact totals row (computed with decimals, not spreadsheet formulas)
  const totalRow: Record<string, unknown> = {
    date: "TOTAL",
    invQty: n(totals.invoicedQuantity as string),
    txnL: n(totals.transactionLitres as string),
    varL: n(totals.netLitreVariance as string),
    invAmt: n(totals.invoicedExclTotal as string),
    expAmt: n(totals.expectedAmount as string),
    varA: n(totals.netAmountVariance as string),
    count: totals.transactionsMatchedToGroups,
  };
  for (const s of totals.categorySplit) {
    totalRow[`L_${s.categoryId}`] = n(s.litres);
    totalRow[`A_${s.categoryId}`] = n(s.amount);
  }
  rec.addRow(totalRow).font = { bold: true };

  /* ---------------- Exceptions ---------------- */
  const ex = wb.addWorksheet("Exceptions");
  header(ex, [
    { header: "Severity", key: "sev", width: 10 },
    { header: "Code", key: "code", width: 28 },
    { header: "Message", key: "msg", width: 100 },
    { header: "Resolution", key: "res", width: 12 },
    { header: "Note", key: "note", width: 40 },
    { header: "Resolved by", key: "by", width: 18 },
  ]);
  for (const e of batch.exceptions) {
    const r = ex.addRow({ sev: e.severity, code: e.code, msg: e.message, res: e.resolution, note: e.resolutionNote, by: e.resolvedBy ? `${e.resolvedBy} ${e.resolvedAt?.toLocaleString("en-ZA") ?? ""}` : null });
    r.alignment = { wrapText: true, vertical: "top" };
  }

  /* ---------------- Transactions ---------------- */
  const tx = wb.addWorksheet("Transactions");
  header(tx, [
    { header: "Business date", key: "date", width: 12 },
    { header: "Time", key: "time", width: 9 },
    { header: "Export", key: "profile", width: 8 },
    { header: "Transaction #", key: "ext", width: 14 },
    { header: "Depot", key: "depot", width: 22 },
    { header: "Registration", key: "reg", width: 13 },
    { header: "Vehicle / unit", key: "veh", width: 30 },
    { header: "Fleet group", key: "fleet", width: 16 },
    { header: "Fuel category", key: "cat", width: 15 },
    { header: "Litres", key: "litres", width: 11, fmt: LITRES },
    { header: "Price", key: "price", width: 10, fmt: PRICE },
    { header: "Amount", key: "amount", width: 13, fmt: MONEY2 },
    { header: "Result", key: "bucket", width: 11 },
    { header: "Group status", key: "status", width: 17 },
    { header: "Invoice", key: "invoice", width: 13 },
    { header: "Note", key: "note", width: 30 },
    { header: "Source file", key: "file", width: 30 },
    { header: "Row", key: "row", width: 6 },
  ]);
  const bts = await prisma.batchTransaction.findMany({ where: { batchId } });
  const txns = await prisma.fuelTransaction.findMany({ where: { id: { in: bts.map((b) => b.transactionId) } }, include: { importFile: { select: { originalName: true } } } });
  const txnById = new Map(txns.map((t) => [t.id, t]));
  const matchByKey = new Map(batch.matches.map((m) => [m.key, m]));
  const sorted = [...bts].sort((a, b) => {
    const ta = txnById.get(a.transactionId)!;
    const tb = txnById.get(b.transactionId)!;
    return ta.timestamp.localeCompare(tb.timestamp) || ta.externalId.localeCompare(tb.externalId);
  });
  for (const b of sorted) {
    const t = txnById.get(b.transactionId)!;
    const m = b.matchKey ? matchByKey.get(b.matchKey) : undefined;
    tx.addRow({
      date: t.businessDate,
      time: t.timestamp.slice(11, 16),
      profile: t.profileCode,
      ext: t.externalId,
      depot: t.depot,
      reg: t.registration,
      veh: t.vehicle,
      fleet: t.fleetGroup,
      cat: b.categoryId ? (catName.get(b.categoryId) ?? b.categoryId) : null,
      litres: n(t.litres),
      price: n(t.unitPrice),
      amount: n(t.amount),
      bucket: b.bucket,
      status: m?.status ?? null,
      invoice: m?.invoiceNumber ?? null,
      note: b.note,
      file: t.importFile.originalName,
      row: t.sourceRow,
    });
  }

  /* ---------------- Unmatched ---------------- */
  const um = wb.addWorksheet("Needs Attention");
  header(um, [
    { header: "Date", key: "date", width: 11 },
    { header: "Site", key: "site", width: 20 },
    { header: "Account", key: "account", width: 22 },
    { header: "Status", key: "status", width: 17 },
    { header: "Invoice", key: "invoice", width: 13 },
    { header: "Invoiced L", key: "invQty", width: 13, fmt: LITRES },
    { header: "Transaction L", key: "txnL", width: 13, fmt: LITRES },
    { header: "Litre variance", key: "varL", width: 12, fmt: LITRES },
    { header: "Amount variance", key: "varA", width: 14, fmt: MONEY4 },
    { header: "Suggested cause", key: "diag", width: 100 },
  ]);
  for (const m of batch.matches.filter((x) => x.status !== "MATCHED")) {
    um.addRow({
      date: m.businessDate,
      site: m.siteName,
      account: m.accountName,
      status: m.status,
      invoice: m.invoiceNumber,
      invQty: n(m.invoiceQuantity),
      txnL: m.transactionCount ? n(m.transactionLitres) : null,
      varL: n(m.litreVariance),
      varA: n(m.amountVariance),
      diag: (m.diagnostics as { message: string }[]).map((d) => d.message).join("\n") || null,
    }).alignment = { wrapText: true, vertical: "top" };
  }

  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  return { buffer, fileName: `fuel-validation-${batch.number}-v${batch.version}-${batch.periodFrom}_${batch.periodTo}.xlsx` };
}

export async function buildBatchCsv(batchId: string): Promise<{ text: string; fileName: string }> {
  const batch = await prisma.validationBatch.findUniqueOrThrow({ where: { id: batchId }, include: { matches: { orderBy: { sortOrder: "asc" } } } });
  const cols = ["date", "supplier", "site", "account", "status", "issues", "invoice", "invoiced_litres", "transaction_litres", "litre_variance", "invoice_price", "pump_price", "invoiced_excl", "expected_amount", "amount_variance", "transactions"];
  const q = (v: unknown) => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [cols.join(",")];
  for (const m of batch.matches) {
    lines.push(
      [m.businessDate, m.supplierName, m.siteName, m.accountName, m.status, m.issues.join(" "), m.invoiceNumber, m.invoiceQuantity, m.transactionCount ? m.transactionLitres : null, m.litreVariance, m.invoiceUnitPrice, m.transactionUnitPrice, m.invoiceExclTotal, m.expectedAmount, m.amountVariance, m.transactionCount]
        .map((v) => q(v?.toString()))
        .join(","),
    );
  }
  return { text: lines.join("\r\n") + "\r\n", fileName: `fuel-validation-${batch.number}-v${batch.version}.csv` };
}

import "server-only";
import ExcelJS from "exceljs";
import { UNCATEGORISED } from "@/lib/reconcile/categorize";
import { header, LITRES, MONEY2, n } from "./excel";
import type { Report } from "./data";

/** The Reports page as a workbook: one sheet per section, exact figures (cells are display numbers of exact sums). */
export async function buildReportWorkbook(r: Report): Promise<{ buffer: Buffer; fileName: string }> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "JBM Fuel Validator";
  wb.created = new Date();
  const p = r.params;
  const cats = r.categories.filter((c) => c.id !== UNCATEGORISED || r.split.total.cells[UNCATEGORISED]?.litres.isZero() === false);

  const ws = wb.addWorksheet("Summary");
  ws.columns = [{ width: 44 }, { width: 60 }];
  ws.addRow([`Fuel report ${p.from} to ${p.to}`]).font = { bold: true, size: 14 };
  ws.addRow([p.provisional ? "Includes batches still in review (provisional): figures marked * can still change" : "Approved batches only"]);
  ws.addRow([]);
  const kv = (k: string, v: ExcelJS.CellValue) => { const row = ws.addRow([k, v]); row.getCell(1).font = { bold: true }; };
  const c = r.coverage;
  kv("Transactions dated in the period", c.transactions);
  kv("In approved batches", c.approved);
  kv("  of which excluded by a depot rule", c.approvedExcluded);
  kv("  of which held as accepted exceptions", c.approvedHeld);
  kv("In batches still in review", c.provisional);
  kv("Not in any batch", c.notInBatch);
  if (c.notInBatchDates.length) kv("Days with transactions not in a batch", c.notInBatchDates.join(", "));
  ws.addRow([]);
  ws.addRow(["Batches used"]).font = { bold: true };
  for (const b of r.batches) ws.addRow([`#${b.number} v${b.version} ${b.name}`, `${b.periodFrom} to ${b.periodTo} · ${b.status}${b.approvedBy ? ` · approved by ${b.approvedBy}` : ""}`]);
  ws.addRow([]);
  ws.addRow(["Where batches overlap, each group and transaction is counted once: from the most recently approved batch, otherwise the most recent batch in review."]);

  const split = wb.addWorksheet("Fuel split by month");
  header(split, [
    { header: "Month", key: "month", width: 12 },
    ...cats.flatMap((k) => [{ header: `${k.name} litres`, key: `${k.id}_l`, width: 16, fmt: LITRES }, { header: `${k.name} amount`, key: `${k.id}_a`, width: 18, fmt: MONEY2 }]),
    { header: "Total litres", key: "tl", width: 16, fmt: LITRES }, { header: "Total amount", key: "ta", width: 18, fmt: MONEY2 }, { header: "Provisional", key: "prov", width: 12 },
  ]);
  for (const row of [...r.split.rows, r.split.total]) {
    const x = split.addRow({
      month: row.month, ...Object.fromEntries(cats.flatMap((k) => [[`${k.id}_l`, n(row.cells[k.id]?.litres)], [`${k.id}_a`, n(row.cells[k.id]?.amount)]])),
      tl: n(row.total.litres), ta: n(row.total.amount), prov: row.provisional ? "*" : "",
    });
    if (row.month === "Total") x.font = { bold: true };
  }

  const spend = wb.addWorksheet("Spend by site");
  header(spend, [
    { header: "Supplier", key: "supplierName", width: 30 }, { header: "Site", key: "siteName", width: 20 }, { header: "Transactions", key: "transactions", width: 13 },
    { header: "Litres dispensed", key: "litres", width: 16, fmt: LITRES }, { header: "At contract price", key: "expectedAmount", width: 18, fmt: MONEY2 }, { header: "Invoices", key: "invoices", width: 10 },
    { header: "Litres invoiced", key: "invoicedQuantity", width: 16, fmt: LITRES }, { header: "Invoiced excl. VAT", key: "invoicedExcl", width: 18, fmt: MONEY2 }, { header: "Invoiced incl. VAT", key: "invoicedIncl", width: 18, fmt: MONEY2 },
    { header: "Invoiced − at contract price", key: "amountVariance", width: 18, fmt: MONEY2 }, { header: "Litres not invoiced", key: "uninvoicedLitres", width: 18, fmt: LITRES },
  ]);
  for (const s of r.spend) spend.addRow({ ...s, litres: n(s.litres), expectedAmount: n(s.expectedAmount), invoicedQuantity: n(s.invoicedQuantity), invoicedExcl: n(s.invoicedExcl), invoicedIncl: n(s.invoicedIncl), amountVariance: n(s.amountVariance), uninvoicedLitres: n(s.uninvoicedLitres) });

  const vm = wb.addWorksheet("Variances by month");
  header(vm, [
    { header: "Month", key: "month", width: 12 }, { header: "Groups", key: "groups", width: 9 }, { header: "Matched", key: "matched", width: 9 }, { header: "Price variance", key: "priceVariance", width: 12 },
    { header: "Quantity variance", key: "qtyVariance", width: 12 }, { header: "Amount variance", key: "amountVariance", width: 12 }, { header: "Not invoiced", key: "uninvoiced", width: 12 }, { header: "Invoiced, no fuel", key: "noTransactions", width: 12 },
    { header: "Net litres (invoiced − dispensed, all groups)", key: "netLitreVariance", width: 20, fmt: LITRES }, { header: "Net amount (invoiced − at contract price, all groups)", key: "netAmountVariance", width: 20, fmt: MONEY2 }, { header: "Provisional", key: "prov", width: 12 },
  ]);
  for (const v of r.variances) vm.addRow({ ...v, netLitreVariance: n(v.netLitreVariance), netAmountVariance: n(v.netAmountVariance), prov: v.provisional ? "*" : "" });

  const lv = wb.addWorksheet("Largest variances");
  header(lv, [
    { header: "Date", key: "businessDate", width: 12 }, { header: "Supplier", key: "supplierName", width: 28 }, { header: "Site", key: "siteName", width: 18 }, { header: "Account", key: "accountName", width: 22 },
    { header: "Outcome", key: "status", width: 18 }, { header: "Invoice", key: "invoiceNumber", width: 14 }, { header: "Litres (invoiced − dispensed)", key: "litreVariance", width: 18, fmt: LITRES },
    { header: "Amount (invoiced − contract)", key: "amountVariance", width: 18, fmt: MONEY2 }, { header: "Batch", key: "batch", width: 10 }, { header: "Provisional", key: "prov", width: 12 },
  ]);
  for (const m of r.largest) lv.addRow({ ...m, litreVariance: n(m.litreVariance), amountVariance: n(m.amountVariance), batch: `#${m.batchNumber}`, prov: m.provisional ? "*" : "" });

  const veh = wb.addWorksheet("Fuel per vehicle");
  const catName = new Map(r.categories.map((k) => [k.id, k.name]));
  header(veh, [
    { header: "Registration", key: "registration", width: 16 }, { header: "Vehicle / unit (as exported)", key: "unit", width: 30 }, { header: "Fleet group", key: "fleetGroup", width: 14 }, { header: "Category", key: "cat", width: 16 },
    { header: "Fills", key: "fills", width: 8 }, { header: "Litres", key: "litres", width: 14, fmt: LITRES }, { header: "Average fill", key: "averageFill", width: 13, fmt: LITRES },
    { header: "Amount charged", key: "amount", width: 16, fmt: MONEY2 }, { header: "First", key: "first", width: 12 }, { header: "Last", key: "last", width: 12 }, { header: "Provisional", key: "prov", width: 12 },
  ]);
  for (const v of r.vehicles) veh.addRow({ ...v, unit: v.units.join(", "), cat: v.categoryId ? catName.get(v.categoryId) ?? v.categoryId : "Several", litres: n(v.litres), averageFill: n(v.averageFill), amount: n(v.amount), prov: v.provisional ? "*" : "" });

  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  return { buffer, fileName: `fuel-report-${p.from}-to-${p.to}${p.provisional ? "-provisional" : ""}.xlsx` };
}

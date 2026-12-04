import "server-only";
import { Decimal } from "@/lib/money";
import type { FuelTransaction, Invoice } from "@/lib/domain/types";
import type { Prisma } from "@/generated/prisma/client";

type DbDecimal = { toString(): string };
export const dec = (d: DbDecimal): Decimal => new Decimal(d.toString());
export const decOrNull = (d: DbDecimal | null | undefined): Decimal | null => (d == null ? null : new Decimal(d.toString()));
/** Domain Decimal -> string accepted by Prisma Decimal columns */
export const toDb = (d: Decimal): string => d.toFixed();
export const toDbOrNull = (d: Decimal | null): string | null => (d === null ? null : d.toFixed());

type DbTxn = Prisma.FuelTransactionGetPayload<{ include: { importFile: { select: { originalName: true } } } }>;

export function txnToDomain(t: DbTxn): FuelTransaction {
  return {
    id: t.id,
    profileCode: t.profileCode,
    sourceFile: t.importFile.originalName,
    sourceRow: t.sourceRow,
    externalId: t.externalId,
    businessDate: t.businessDate,
    timestamp: t.timestamp,
    altBusinessDate: t.altBusinessDate,
    depot: t.depot,
    fleetGroup: t.fleetGroup,
    registration: t.registration,
    vehicle: t.vehicle,
    litres: dec(t.litres),
    unitPrice: dec(t.unitPrice),
    amount: dec(t.amount),
    type: t.type,
  };
}

type DbInvoice = Prisma.InvoiceGetPayload<{ include: { lines: true; importFile: { select: { originalName: true } } } }>;

export function invoiceToDomain(i: DbInvoice): Invoice {
  return {
    id: i.id,
    number: i.number,
    documentTitle: i.documentTitle,
    isCopy: i.isCopy,
    date: i.date,
    dueDate: i.dueDate,
    reference: i.reference,
    supplierName: i.supplierName,
    supplierVatNumber: i.supplierVatNumber,
    customerName: i.customerName,
    customerVatNumber: i.customerVatNumber,
    totalDiscount: dec(i.totalDiscount),
    totalExclusive: dec(i.totalExclusive),
    totalVat: dec(i.totalVat),
    grandTotal: dec(i.grandTotal),
    amountDecimals: i.amountDecimals,
    lines: [...i.lines]
      .sort((a, b) => a.lineNo - b.lineNo)
      .map((l) => ({
        id: l.id,
        lineNo: l.lineNo,
        description: l.description,
        quantity: dec(l.quantity),
        unitPrice: dec(l.unitPrice),
        discountPercent: dec(l.discountPercent),
        vatPercent: dec(l.vatPercent),
        exclTotal: dec(l.exclTotal),
        inclTotal: dec(l.inclTotal),
      })),
    sourceFile: i.importFile?.originalName ?? "manual entry",
    sourcePages: i.sourcePages,
    extractionMethod: i.extractionMethod,
    crossCheckStatus: i.crossCheckStatus,
  };
}

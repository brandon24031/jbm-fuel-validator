import "server-only";
import { z } from "zod";
import { Decimal } from "@/lib/money";
import type { ValidationSettings } from "@/lib/domain/types";
import type { CompareSettings } from "@/lib/compare/tmsMatch";
import { prisma } from "./db";

const decimalString = z.string().regex(/^\d+(\.\d+)?$/, "Must be a non-negative number");

export const SETTING_SCHEMAS = {
  validation: z.object({
    litreTolerance: decimalString.default("0"),
    amountTolerance: decimalString.default("0"),
    roundingMode: z.enum(["HALF_UP", "HALF_EVEN", "DOWN"]).default("HALF_UP"),
    rowAmountTolerance: decimalString.default("0.01"),
    contractPriceMismatch: z.enum(["ERROR", "WARNING"]).default("WARNING"),
    diagnosticDays: z.coerce.number().int().min(0).max(7).default(1),
    diagnosticMaxCombination: z.coerce.number().int().min(1).max(3).default(3),
    autoConfirmTextInvoices: z.boolean().default(true),
  }),
  /** TMS <-> FMS/RPS comparison */
  comparison: z.object({
    /** Max |TMS litres - pump litres| still counted as the same fill (the TMS often rounds: 400 vs 400.27). */
    litreTolerance: decimalString.default("1"),
    /** Max days between the TMS date and the pump date (TMS office capture is often date-only or a day late). */
    dateWindowDays: z.coerce.number().int().min(0).max(3).default(1),
    /** Max pump transactions (or TMS fills) making up one split fill; 1 = no split matching. */
    maxSplitParts: z.coerce.number().int().min(1).max(4).default(3),
    /** Fills of one vehicle at different places closer together than this are a check; 0 = off. */
    placesApartMinutes: z.coerce.number().int().min(0).max(720).default(60),
  }),
  security: z.object({
    sessionHours: z.coerce.number().int().min(1).max(168).default(12),
    maxFailedLogins: z.coerce.number().int().min(3).max(20).default(5),
    lockoutMinutes: z.coerce.number().int().min(1).max(1440).default(15),
    minPasswordLength: z.coerce.number().int().min(8).max(64).default(10),
  }),
  storage: z.object({
    filesPath: z.string().min(3).default(process.env.FILE_STORAGE_PATH ?? "C:/FuelValidator/files"),
    maxUploadMb: z.coerce.number().int().min(1).max(500).default(50),
  }),
  ocr: z.object({
    enabled: z.boolean().default(false),
    model: z.string().default(""),
    /** OpenRouter PDF handling: native (model reads the PDF), mistral-ocr (OCR engine), pdf-text (text layer only) */
    pdfEngine: z.enum(["native", "mistral-ocr", "pdf-text"]).default("native"),
    /** AES-256-GCM encrypted OpenRouter API key (see crypto.ts) */
    apiKeyEncrypted: z.string().default(""),
    timeoutSeconds: z.coerce.number().int().min(10).max(600).default(120),
    maxPagesPerRun: z.coerce.number().int().min(1).max(200).default(20),
    /** Independently re-read EVERY invoice PDF with AI and compare field by field with the stored invoice. */
    crossCheckEnabled: z.boolean().default(true),
    /** Model for the cross-check; empty = same as the OCR model. A different model makes shared mistakes less likely. */
    crossCheckModel: z.string().default(""),
    /** AI drafts set-up for new suppliers, layouts, CSV formats, categories and depots (applied only by a person). */
  }),
} as const;

export type SettingKey = keyof typeof SETTING_SCHEMAS;
export type SettingValue<K extends SettingKey> = z.infer<(typeof SETTING_SCHEMAS)[K]>;

export async function getSetting<K extends SettingKey>(key: K): Promise<SettingValue<K>> {
  const row = await prisma.setting.findUnique({ where: { key } });
  return SETTING_SCHEMAS[key].parse(row?.value ?? {}) as SettingValue<K>;
}

export async function saveSetting<K extends SettingKey>(key: K, value: unknown, userId: string): Promise<SettingValue<K>> {
  const parsed = SETTING_SCHEMAS[key].parse(value) as SettingValue<K>;
  await prisma.setting.upsert({
    where: { key },
    create: { key, value: parsed as object, updatedById: userId },
    update: { value: parsed as object, updatedById: userId },
  });
  return parsed;
}

export function toValidationSettings(v: SettingValue<"validation">): ValidationSettings {
  return {
    litreTolerance: new Decimal(v.litreTolerance),
    amountTolerance: new Decimal(v.amountTolerance),
    roundingMode: v.roundingMode,
    rowAmountTolerance: new Decimal(v.rowAmountTolerance),
    contractPriceMismatch: v.contractPriceMismatch,
    diagnosticDays: v.diagnosticDays,
    diagnosticMaxCombination: v.diagnosticMaxCombination,
  };
}

export function toCompareSettings(v: SettingValue<"comparison">): CompareSettings {
  return { litreTolerance: new Decimal(v.litreTolerance), dateWindowDays: v.dateWindowDays, maxSplitParts: v.maxSplitParts, placesApartMinutes: v.placesApartMinutes };
}

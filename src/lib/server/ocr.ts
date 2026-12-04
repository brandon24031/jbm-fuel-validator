import "server-only";
import { PDFDocument } from "pdf-lib";
import { z } from "zod";
import { getSetting } from "./settings";
import { decryptSecret } from "./crypto";

const NUM = { type: "string", description: "Exactly as printed, digits and decimal point only, no thousands separators or currency symbol" };
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["invoices"],
  properties: {
    invoices: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["number", "date", "reference", "supplierName", "supplierVatNumber", "customerName", "amountDecimals", "lines", "grandTotal"],
        properties: {
          number: { type: "string" },
          date: { type: "string", description: "Invoice date as YYYY-MM-DD" },
          reference: { type: "string" },
          supplierName: { type: "string" },
          supplierVatNumber: { type: "string" },
          customerName: { type: "string", description: "The customer / TO party name" },
          amountDecimals: { type: "integer", description: "Number of decimals printed on the line totals" },
          grandTotal: NUM,
          lines: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["description", "quantity", "unitPrice", "discountPercent", "vatPercent", "exclTotal", "inclTotal"],
              properties: { description: { type: "string" }, quantity: NUM, unitPrice: NUM, discountPercent: NUM, vatPercent: NUM, exclTotal: NUM, inclTotal: NUM },
            },
          },
        },
      },
    },
  },
} as const;

const numStr = z.string().trim().transform((s) => s.replace(/[\s,R]/g, "")).pipe(z.string().regex(/^-?\d+(\.\d+)?$/));
export const OcrResultSchema = z.object({
  invoices: z.array(
    z.object({
      number: z.string().trim().min(1),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      reference: z.string(),
      supplierName: z.string().min(1),
      supplierVatNumber: z.string(),
      customerName: z.string().min(1),
      amountDecimals: z.number().int().min(0).max(4),
      grandTotal: numStr,
      lines: z.array(z.object({ description: z.string(), quantity: numStr, unitPrice: numStr, discountPercent: numStr, vatPercent: numStr, exclTotal: numStr, inclTotal: numStr })).min(1),
    }),
  ),
});
export type OcrResult = z.infer<typeof OcrResultSchema>;

async function extractPage(pdf: Uint8Array, pageNumber: number): Promise<Uint8Array> {
  const src = await PDFDocument.load(pdf, { ignoreEncryption: true });
  const out = await PDFDocument.create();
  const [page] = await out.copyPages(src, [pageNumber - 1]);
  out.addPage(page!);
  return out.save();
}

/** Send one PDF page to OpenRouter and return the structured, validated extraction plus the raw response. */
export async function ocrInvoicePage(pdf: Uint8Array, pageNumber: number): Promise<{ result: OcrResult; raw: unknown; model: string }> {
  const s = await getSetting("ocr");
  if (!s.enabled) throw new Error("AI OCR is switched off in Settings");
  if (!s.model) throw new Error("No OpenRouter model is configured in Settings");
  if (!s.apiKeyEncrypted) throw new Error("No OpenRouter API key is configured in Settings");
  const apiKey = decryptSecret(s.apiKeyEncrypted);
  const page = await extractPage(pdf, pageNumber);

  const body = {
    model: s.model,
    temperature: 0,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "text",
            text:
              "Extract every tax invoice on this page. Copy values exactly as printed; never calculate, round or guess. " +
              "Numbers: digits and decimal point only. Dates: convert DD/MM/YYYY to YYYY-MM-DD. " +
              "If a value is not printed, use an empty string (or 0 for discount/VAT percentages when the column is blank).",
          },
          { type: "file", file: { filename: `page-${pageNumber}.pdf`, file_data: `data:application/pdf;base64,${Buffer.from(page).toString("base64")}` } },
        ],
      },
    ],
    response_format: { type: "json_schema", json_schema: { name: "invoices", strict: true, schema: SCHEMA } },
    plugins: [{ id: "file-parser", pdf: { engine: s.pdfEngine } }],
  };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), s.timeoutSeconds * 1000);
  let res: Response;
  try {
    res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "X-Title": "Fuel Validator" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (e) {
    throw new Error(ctrl.signal.aborted ? `OpenRouter did not answer within ${s.timeoutSeconds} s` : `OpenRouter request failed: ${(e as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
  const raw = (await res.json().catch(() => null)) as { choices?: { message?: { content?: string } }[]; error?: { message?: string } } | null;
  if (!res.ok) throw new Error(`OpenRouter error ${res.status}: ${raw?.error?.message ?? "unknown"}`);
  const content = raw?.choices?.[0]?.message?.content;
  if (!content) throw new Error("OpenRouter returned no content");
  let parsed: unknown;
  try {
    parsed = JSON.parse(content.replace(/^```(json)?\s*|\s*```$/g, ""));
  } catch {
    throw new Error("The AI response was not valid JSON");
  }
  const result = OcrResultSchema.parse(parsed);
  if (!result.invoices.length) throw new Error("The AI found no invoice on this page");
  return { result, raw, model: s.model };
}

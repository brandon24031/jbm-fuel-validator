import "server-only";
import { getSetting } from "./settings";
import { decryptSecret } from "./crypto";

type Part = { type: "text"; text: string } | { type: "file"; file: { filename: string; file_data: string } };

/**
 * One structured-output request to OpenRouter. The answer must parse as JSON and
 * match `schema` (strict); callers validate it again with zod before using it.
 */
export async function callOpenRouterJson(opts: {
  model: string;
  content: Part[];
  schemaName: string;
  schema: object;
  withPdf?: boolean;
}): Promise<{ json: unknown; raw: unknown; model: string }> {
  const s = await getSetting("ocr");
  if (!opts.model) throw new Error("No OpenRouter model is configured in Settings");
  if (!s.apiKeyEncrypted) throw new Error("No OpenRouter API key is configured in Settings");
  const apiKey = decryptSecret(s.apiKeyEncrypted);
  const body = {
    model: opts.model,
    temperature: 0,
    messages: [{ role: "user", content: opts.content }],
    response_format: { type: "json_schema", json_schema: { name: opts.schemaName, strict: true, schema: opts.schema } },
    ...(opts.withPdf ? { plugins: [{ id: "file-parser", pdf: { engine: s.pdfEngine } }] } : {}),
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
  try {
    return { json: JSON.parse(content.replace(/^```(json)?\s*|\s*```$/g, "")), raw, model: opts.model };
  } catch {
    throw new Error("The AI response was not valid JSON");
  }
}

/** Model used to draft set-up suggestions (the main AI model). */
export async function assistModel(): Promise<string> {
  const s = await getSetting("ocr");
  if (!s.assistEnabled) throw new Error("AI set-up suggestions are switched off in Settings");
  if (!s.model) throw new Error("No OpenRouter model is configured in Settings");
  if (!s.apiKeyEncrypted) throw new Error("No OpenRouter API key is configured in Settings");
  return s.model;
}

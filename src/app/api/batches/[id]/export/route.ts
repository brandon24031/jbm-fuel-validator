import { requirePermission, ForbiddenError } from "@/lib/server/auth";
import { buildBatchWorkbook, buildBatchCsv } from "@/lib/server/reports/excel";
import { audit } from "@/lib/server/audit";

export const runtime = "nodejs";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requirePermission("reports.export");
    const { id } = await params;
    const format = new URL(req.url).searchParams.get("format") === "csv" ? "csv" : "xlsx";
    if (format === "csv") {
      const { text, fileName } = await buildBatchCsv(id);
      await audit(user, "BATCH_EXPORTED", "ValidationBatch", id, { format });
      return new Response("\uFEFF" + text, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${fileName}"`, "Cache-Control": "private, no-store" } });
    }
    const { buffer, fileName } = await buildBatchWorkbook(id);
    await audit(user, "BATCH_EXPORTED", "ValidationBatch", id, { format });
    return new Response(new Uint8Array(buffer), {
      headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${fileName}"`, "Cache-Control": "private, no-store" },
    });
  } catch (e) {
    return new Response(e instanceof Error ? e.message : "Error", { status: e instanceof ForbiddenError ? 403 : 500 });
  }
}

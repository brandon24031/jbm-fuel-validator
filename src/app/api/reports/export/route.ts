import { requirePermission, ForbiddenError } from "@/lib/server/auth";
import { defaultReportParams, loadReport } from "@/lib/server/reports/data";
import { buildReportWorkbook } from "@/lib/server/reports/reportExcel";
import { audit } from "@/lib/server/audit";

export const runtime = "nodejs";

export async function GET(req: Request) {
  try {
    const user = await requirePermission("reports.export");
    const q = Object.fromEntries(new URL(req.url).searchParams);
    const params = await defaultReportParams(q);
    const { buffer, fileName } = await buildReportWorkbook(await loadReport(params));
    await audit(user, "REPORT_EXPORTED", "Report", null, { ...params });
    return new Response(new Uint8Array(buffer), {
      headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${fileName}"`, "Cache-Control": "private, no-store" },
    });
  } catch (e) {
    return new Response(e instanceof Error ? e.message : "Error", { status: e instanceof ForbiddenError ? 403 : 500 });
  }
}

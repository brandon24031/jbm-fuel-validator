import { requirePermission, ForbiddenError } from "@/lib/server/auth";
import { comparePeriod, loadComparison } from "@/lib/server/compare";
import { buildReport } from "@/lib/server/reports/compareExcel";
import { isReportKind } from "@/lib/reports/catalogue";
import { audit } from "@/lib/server/audit";

export const runtime = "nodejs";

/** Download one of the Excel reports (catalogue.ts) for a period: /api/reports/<kind>?from=YYYY-MM-DD&to=YYYY-MM-DD */
export async function GET(req: Request, ctx: { params: Promise<{ kind: string }> }) {
  try {
    const user = await requirePermission("reports.export");
    const { kind } = await ctx.params;
    if (!isReportKind(kind)) return new Response("Unknown report", { status: 404 });
    const period = await comparePeriod(Object.fromEntries(new URL(req.url).searchParams));
    const { buffer, fileName } = await buildReport(kind, await loadComparison(period.from, period.to), { generatedBy: user.displayName || user.username });
    await audit(user, "REPORT_EXPORTED", "Report", kind, period);
    return new Response(new Uint8Array(buffer), {
      headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${fileName}"`, "Cache-Control": "private, no-store" },
    });
  } catch (e) {
    return new Response(e instanceof Error ? e.message : "Error", { status: e instanceof ForbiddenError ? 403 : 500 });
  }
}

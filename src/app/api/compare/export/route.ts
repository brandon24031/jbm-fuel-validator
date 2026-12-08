import { requirePermission, ForbiddenError } from "@/lib/server/auth";
import { comparePeriod, loadComparison } from "@/lib/server/compare";
import { buildCompareWorkbook } from "@/lib/server/reports/compareExcel";
import { audit } from "@/lib/server/audit";

export const runtime = "nodejs";

export async function GET(req: Request) {
  try {
    const user = await requirePermission("reports.export");
    const q = Object.fromEntries(new URL(req.url).searchParams);
    const period = await comparePeriod(q);
    const { buffer, fileName } = await buildCompareWorkbook(await loadComparison(period.from, period.to), { generatedBy: user.displayName || user.username });
    await audit(user, "COMPARISON_EXPORTED", "Comparison", null, period);
    return new Response(new Uint8Array(buffer), {
      headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${fileName}"`, "Cache-Control": "private, no-store" },
    });
  } catch (e) {
    return new Response(e instanceof Error ? e.message : "Error", { status: e instanceof ForbiddenError ? 403 : 500 });
  }
}

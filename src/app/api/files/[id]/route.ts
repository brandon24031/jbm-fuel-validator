import { requirePermission, ForbiddenError } from "@/lib/server/auth";
import { prisma } from "@/lib/server/db";
import { readStoredFile } from "@/lib/server/storage";
import { audit } from "@/lib/server/audit";

export const runtime = "nodejs";

/** Serve an original uploaded file (inline for PDFs so it can be shown next to the review form). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requirePermission("reports.view");
    const { id } = await params;
    const f = await prisma.importFile.findUnique({ where: { id } });
    if (!f) return new Response("Not found", { status: 404 });
    const data = await readStoredFile(f.storedPath);
    const download = new URL(req.url).searchParams.has("download");
    if (download) await audit(user, "FILE_DOWNLOADED", "ImportFile", f.id, { name: f.originalName });
    const pdf = f.kind === "INVOICES";
    return new Response(new Uint8Array(data), {
      headers: {
        "Content-Type": pdf ? "application/pdf" : "text/csv; charset=utf-8",
        "Content-Disposition": `${download || !pdf ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(f.originalName)}`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (e) {
    return new Response(e instanceof Error ? e.message : "Error", { status: e instanceof ForbiddenError ? 403 : 500 });
  }
}

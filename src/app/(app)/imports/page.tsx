import Link from "next/link";
import { requirePagePermission } from "@/lib/server/auth";
import { prisma } from "@/lib/server/db";
import { Card, PageHeader, dt, Empty, Badge } from "@/components/ui";
import { TransactionUpload } from "./TransactionUpload";
import { getSetting } from "@/lib/server/settings";

export default async function ImportsPage() {
  const user = await requirePagePermission("reports.view");
  const files = await prisma.importFile.findMany({ where: { kind: "TRANSACTIONS" }, orderBy: { uploadedAt: "desc" }, take: 200 });
  const ranges = await prisma.fuelTransaction.groupBy({ by: ["importFileId"], _min: { businessDate: true }, _max: { businessDate: true }, where: { importFileId: { in: files.map((f) => f.id) } } });
  const range = new Map(ranges.map((r) => [r.importFileId, `${r._min.businessDate} → ${r._max.businessDate}`]));
  const accounts = await prisma.fleetAccount.findMany({ orderBy: { code: "asc" } });
  const canSuggest = user.permissions.has("reference.manage") && (await getSetting("ocr")).assistEnabled;
  return (
    <>
      <PageHeader title="Transaction imports" subtitle="Fuel transaction exports from the FMS and RPS systems" />
      {user.permissions.has("imports.upload") && (
        <Card title="Import exports">
          <TransactionUpload fleetGroups={accounts.map((a) => a.code)} canSuggest={canSuggest} />
        </Card>
      )}
      <Card title="Import history">
        {files.length === 0 ? <Empty>No exports imported yet.</Empty> : (
          <table className="data">
            <thead><tr><th>File</th><th>Export</th><th>Fleet group</th><th>Dates</th><th className="num">Rows</th><th className="num">New</th><th className="num">Already imported</th><th className="num">Skipped</th><th>Warnings</th><th>Uploaded</th></tr></thead>
            <tbody>
              {files.map((f) => {
                const warnings = (f.issues as { severity: string }[]).filter((i) => i.severity !== "INFO").length;
                return (
                  <tr key={f.id}>
                    <td><Link className="underline" href={`/imports/${f.id}`}>{f.originalName}</Link></td>
                    <td>{f.profileCode}</td>
                    <td>{f.fleetGroup ?? "per row"}</td>
                    <td>{range.get(f.id) ?? "—"}</td>
                    <td className="num">{f.rowCount}</td>
                    <td className="num">{f.insertedCount}</td>
                    <td className="num">{f.duplicateCount}</td>
                    <td className="num">{f.skippedCount}</td>
                    <td>{warnings ? <Badge tone="amber">{warnings}</Badge> : "—"}</td>
                    <td>{f.uploadedBy}, {dt(f.uploadedAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}

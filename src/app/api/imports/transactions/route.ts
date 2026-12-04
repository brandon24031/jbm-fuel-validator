import { NextResponse } from "next/server";
import { requirePermission, ForbiddenError } from "@/lib/server/auth";
import { importTransactionFile } from "@/lib/server/services/transactions";
import { getSetting } from "@/lib/server/settings";
import { errorMessage } from "@/lib/server/action";

export const runtime = "nodejs";

export async function POST(req: Request) {
  try {
    const user = await requirePermission("imports.upload");
    const fd = await req.formData();
    const file = fd.get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "No file" }, { status: 400 });
    const { maxUploadMb } = await getSetting("storage");
    if (file.size > maxUploadMb * 1024 * 1024) return NextResponse.json({ error: `File is larger than ${maxUploadMb} MB` }, { status: 413 });
    if (!/\.csv$/i.test(file.name)) return NextResponse.json({ error: "Only .csv exports are accepted" }, { status: 400 });
    const override = String(fd.get("fleetGroup") ?? "").trim() || null;
    const outcome = await importTransactionFile(new Uint8Array(await file.arrayBuffer()), file.name, override, user);
    return NextResponse.json(outcome);
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: e instanceof ForbiddenError ? 403 : 500 });
  }
}

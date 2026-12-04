"use server";
import { z } from "zod";
import { requirePermission } from "@/lib/server/auth";
import { act, str } from "@/lib/server/action";
import { runBatch, rerunBatch, resolveException, approveBatch } from "@/lib/server/services/batches";

export async function runBatchAction(fd: FormData) {
  await act(
    async () => {
      const user = await requirePermission("batches.run");
      const id = await runBatch(
        {
          name: str(fd, "name") || `${str(fd, "from")} to ${str(fd, "to")}`,
          periodFrom: str(fd, "from"),
          periodTo: str(fd, "to"),
          supplierIds: fd.getAll("supplierIds").map(String),
          siteIds: fd.getAll("siteIds").map(String),
        },
        user,
      );
      return `/batches/${id}`;
    },
    { ok: "Batch run complete", to: "/batches", errorTo: "/batches/new" },
  );
}

export async function rerunBatchAction(fd: FormData) {
  const id = str(fd, "id");
  await act(
    async () => {
      const user = await requirePermission("batches.run");
      return `/batches/${await rerunBatch(id, user)}`;
    },
    { ok: "Batch re-run as a new version with the current data and settings", to: `/batches/${id}` },
  );
}

export async function resolveExceptionAction(fd: FormData) {
  const batchId = str(fd, "batchId");
  const resolution = z.enum(["ACCEPTED", "FIXED", "OPEN"]).parse(str(fd, "resolution"));
  await act(
    async () => {
      const user = await requirePermission("exceptions.resolve");
      await resolveException(str(fd, "id"), resolution, str(fd, "note"), user);
    },
    { ok: resolution === "OPEN" ? "Exception re-opened" : "Exception resolved", to: `/batches/${batchId}?tab=exceptions` },
  );
}

export async function approveBatchAction(fd: FormData) {
  const id = str(fd, "id");
  await act(
    async () => {
      const user = await requirePermission("batches.approve");
      await approveBatch(id, str(fd, "note"), user);
    },
    { ok: "Batch approved and locked", to: `/batches/${id}` },
  );
}

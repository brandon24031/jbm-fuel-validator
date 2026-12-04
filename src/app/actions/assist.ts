"use server";
import { requirePermission } from "@/lib/server/auth";
import { act, str } from "@/lib/server/action";
import * as AI from "@/lib/server/assist";

/** Every AI set-up action needs reference.manage: the result changes reference data once applied. */
const guard = () => requirePermission("reference.manage");
const drafted = "The AI has drafted a suggestion and the system has checked it. Review it below.";
const toSuggestion = (id: string) => `/assist#s-${id}`;

export async function suggestCategoryRuleAction(fd: FormData) {
  await act(async () => toSuggestion(await AI.suggestCategoryRule(str(fd, "key"), await guard())), { ok: drafted, to: "/assist", errorTo: "/reference?tab=split" });
}

export async function suggestDepotMappingAction(fd: FormData) {
  await act(
    async () => toSuggestion(await AI.suggestDepotMapping(str(fd, "profileCode"), String(fd.get("depot") ?? ""), str(fd, "fleetGroup") || null, await guard())),
    { ok: drafted, to: "/assist", errorTo: "/reference?tab=mappings" },
  );
}

export async function suggestInvoiceSetupAction(fd: FormData) {
  const id = str(fd, "invoiceId");
  await act(async () => toSuggestion(await AI.suggestInvoiceSetup(id, await guard())), { ok: drafted, to: "/assist", errorTo: `/invoices/${id}` });
}

export async function suggestInvoiceTemplateAction(fd: FormData) {
  await act(async () => toSuggestion(await AI.suggestInvoiceTemplate(str(fd, "pageFailureId"), await guard())), { ok: drafted, to: "/assist", errorTo: "/invoices" });
}

/** Called from the upload screen with the first lines of a CSV that matched no known format. */
export async function suggestExportProfileAction(fileName: string, sample: string) {
  await act(async () => toSuggestion(await AI.suggestExportProfile(fileName, AI.sampleOf(sample), await guard())), { ok: drafted, to: "/assist", errorTo: "/imports" });
}

export async function applySuggestionAction(fd: FormData) {
  const id = str(fd, "id");
  let message = "Applied";
  await act(
    async () => {
      message = await AI.applySuggestion(id, await guard());
      return toSuggestion(id);
    },
    { get ok() { return message; }, to: "/assist", errorTo: toSuggestion(id) },
  );
}

export async function recheckSuggestionAction(fd: FormData) {
  const id = str(fd, "id");
  await act(async () => {
    await guard();
    await AI.refreshCheck(id);
    return toSuggestion(id);
  }, { ok: "Checked again against the current data", to: "/assist" });
}

export async function dismissSuggestionAction(fd: FormData) {
  await act(async () => {
    await AI.dismissSuggestion(str(fd, "id"), str(fd, "note"), await guard());
  }, { ok: "Suggestion dismissed", to: "/assist" });
}

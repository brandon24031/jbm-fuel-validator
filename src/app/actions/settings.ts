"use server";
import { requirePermission } from "@/lib/server/auth";
import { act, str } from "@/lib/server/action";
import { getSetting, saveSetting, type SettingKey } from "@/lib/server/settings";
import { encryptSecret } from "@/lib/server/crypto";
import { audit } from "@/lib/server/audit";

const BOOLEAN_FIELDS: Record<string, string[]> = {
  validation: ["allowSelfApproval", "autoConfirmTextInvoices"],
  ocr: ["enabled", "crossCheckEnabled", "assistEnabled"],
};

export async function saveSettingsAction(fd: FormData) {
  const key = str(fd, "_key") as SettingKey;
  await act(
    async () => {
      const user = await requirePermission("settings.manage");
      const before = await getSetting(key);
      const value: Record<string, unknown> = { ...before };
      for (const [k, v] of fd.entries()) if (!k.startsWith("_") && !k.startsWith("$") && k !== "apiKey") value[k] = String(v).trim();
      for (const b of BOOLEAN_FIELDS[key] ?? []) value[b] = fd.get(b) === "on";
      if (key === "ocr") {
        const apiKey = str(fd, "apiKey");
        if (apiKey) value.apiKeyEncrypted = encryptSecret(apiKey);
        if (fd.get("_clearKey") === "on") value.apiKeyEncrypted = "";
      }
      const saved = await saveSetting(key, value, user.id);
      const redact = (o: Record<string, unknown>) => ({ ...o, ...("apiKeyEncrypted" in o ? { apiKeyEncrypted: o.apiKeyEncrypted ? "(set)" : "(none)" } : {}) });
      await audit(user, "SETTINGS_CHANGED", "Setting", key, { before: redact(before as Record<string, unknown>), after: redact(saved as Record<string, unknown>) });
    },
    { ok: "Settings saved", to: `/settings#${key}` },
  );
}

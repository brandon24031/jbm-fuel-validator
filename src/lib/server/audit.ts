import "server-only";
import { prisma } from "./db";

export interface Actor {
  id: string;
  username: string;
}

/** Append-only audit trail. Never update or delete rows in AuditLog. */
export async function audit(actor: Actor | null, action: string, entity: string, entityId: string | null, details?: unknown, ip?: string | null) {
  await prisma.auditLog.create({
    data: {
      userId: actor?.id ?? null,
      username: actor?.username ?? null,
      action,
      entity,
      entityId,
      details: details === undefined ? undefined : JSON.parse(JSON.stringify(details)),
      ip: ip ?? null,
    },
  });
}

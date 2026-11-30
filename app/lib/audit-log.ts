import type { NextRequest } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/app/lib/prisma";

type AuditEvent = {
  actorId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  metadata?: Prisma.InputJsonObject;
};

/**
 * Records security- and business-sensitive activity without storing credentials,
 * session tokens, payment data, or other secrets.
 */
export async function writeAuditLog(request: NextRequest, event: AuditEvent) {
  const rawIp = request.headers.get("x-real-ip");
  const ipAddress = rawIp && rawIp.length <= 64 ? rawIp : null;
  const rawAgent = request.headers.get("user-agent");
  const userAgent = rawAgent ? rawAgent.slice(0, 512) : null;

  await prisma.auditLog.create({
    data: {
      actorId: event.actorId ?? null,
      action: event.action,
      entityType: event.entityType,
      entityId: event.entityId ?? null,
      metadata: event.metadata,
      ipAddress,
      userAgent,
    },
  });
}

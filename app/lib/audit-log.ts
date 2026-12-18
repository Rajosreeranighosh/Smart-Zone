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

type AuditWriter = Pick<Prisma.TransactionClient, "auditLog">;

export function auditRequestContext(request: NextRequest) {
  const rawIp = request.headers.get("x-real-ip");
  const ipAddress = rawIp && rawIp.length <= 64 ? rawIp : null;
  const rawAgent = request.headers.get("user-agent");
  const userAgent = rawAgent ? rawAgent.slice(0, 512) : null;
  return { ipAddress, userAgent };
}

/**
 * Records sensitive activity without storing credentials, session tokens,
 * payment data, or full request bodies. Pass a transaction client when the
 * audit record must commit atomically with the business operation.
 */
export async function writeAuditLog(
  request: NextRequest,
  event: AuditEvent,
  writer: AuditWriter = prisma,
) {
  await writer.auditLog.create({
    data: {
      actorId: event.actorId ?? null,
      action: event.action,
      entityType: event.entityType,
      entityId: event.entityId ?? null,
      metadata: event.metadata,
      ...auditRequestContext(request),
    },
  });
}

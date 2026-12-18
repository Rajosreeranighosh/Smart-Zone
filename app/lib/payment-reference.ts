import { randomUUID } from "node:crypto";

export function newMerchantReference(): string {
  return `SZ-${randomUUID().replaceAll("-", "")}`;
}

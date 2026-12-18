import { PrismaClient, UserRole } from "@prisma/client";
import { randomBytes, scrypt as scryptCallback } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCallback);
const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
const name = process.env.ADMIN_NAME?.trim();
const password = process.env.ADMIN_PASSWORD;

if (!email || !name || !password || password.length < 14 || password.length > 128) {
  console.error("Set ADMIN_EMAIL, ADMIN_NAME, and ADMIN_PASSWORD (14-128 characters).");
  process.exit(1);
}

const salt = randomBytes(16);
const key = await scrypt(password, salt, 64);
const passwordHash = `scrypt$${salt.toString("hex")}$${Buffer.from(key).toString("hex")}`;
const prisma = new PrismaClient();

try {
  await prisma.user.upsert({
    where: { email },
    create: { email, name, passwordHash, role: UserRole.ADMIN, isActive: true },
    update: { name, passwordHash, role: UserRole.ADMIN, isActive: true },
  });
  console.log(`Admin account provisioned for ${email}.`);
} finally {
  await prisma.$disconnect();
}

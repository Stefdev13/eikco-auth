import crypto from "node:crypto";
import { auth } from "./auth";
import { prisma } from "./db";
import {
  isEmailConfigured,
  sendAccountDeletedEmail,
  sendAccountDeletionOtpEmail,
} from "./email";
import { env } from "./env";

const ACCOUNT_DELETE_OTP_LENGTH = 6;
const ACCOUNT_DELETE_OTP_EXPIRES_IN_SECONDS = 1800;
const ACCOUNT_DELETE_OTP_MAX_ATTEMPTS = 3;
const ACCOUNT_DELETE_OTP_RESEND_COOLDOWN_MS = 55_000;
const COMPANION_API_TIMEOUT_MS = 10_000;
const INTERNAL_DELETE_USER_SCOPE = "internal:delete-user";

const OTP_ENCRYPTION_KEY = crypto
  .createHash("sha256")
  .update(`eikco:account-delete-otp:${env.secret}`)
  .digest();

type SessionUser = {
  id: string;
  email: string;
  name: string;
};

export type AccountDeletionResult =
  | { ok: true }
  | {
      ok: false;
      status: 400 | 403 | 429 | 500 | 502 | 503;
      code: string;
      message: string;
    };

function deleteOtpIdentifier(userId: string): string {
  return `delete-account-otp:${userId}`;
}

function generateSixDigitOtp(): string {
  return crypto
    .randomInt(0, 10 ** ACCOUNT_DELETE_OTP_LENGTH)
    .toString()
    .padStart(ACCOUNT_DELETE_OTP_LENGTH, "0");
}

function encryptDeleteOtp(userId: string, otp: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", OTP_ENCRYPTION_KEY, iv);
  cipher.setAAD(Buffer.from(userId, "utf8"));
  const encrypted = Buffer.concat([
    cipher.update(otp, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}.${tag.toString("hex")}.${encrypted.toString("hex")}`;
}

function decryptDeleteOtp(userId: string, payload: string): string | null {
  const parts = payload.split(".");
  if (parts.length !== 3) return null;
  const [ivHex, tagHex, ciphertextHex] = parts;
  if (!ivHex || !tagHex || !ciphertextHex) return null;

  try {
    const iv = Buffer.from(ivHex, "hex");
    const tag = Buffer.from(tagHex, "hex");
    const ciphertext = Buffer.from(ciphertextHex, "hex");
    if (iv.length !== 12 || tag.length !== 16) return null;

    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      OTP_ENCRYPTION_KEY,
      iv,
    );
    decipher.setAAD(Buffer.from(userId, "utf8"));
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    return decrypted.toString("utf8");
  } catch {
    return null;
  }
}

function constantTimeOtpEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function parseStoredOtpValue(
  raw: string,
): { encryptedOtp: string; attempts: number } | null {
  const separator = raw.lastIndexOf(":");
  if (separator <= 0) return null;
  const encryptedOtp = raw.slice(0, separator);
  const attempts = Number.parseInt(raw.slice(separator + 1), 10);
  if (!Number.isInteger(attempts) || attempts < 0) return null;
  return { encryptedOtp, attempts };
}

/**
 * Issues (or reuses an active unexpired) 6-digit account-deletion OTP
 * encrypted at rest and sends it via SES.
 */
export async function requestAccountDeletionOtp(
  user: SessionUser,
): Promise<AccountDeletionResult> {
  if (!isEmailConfigured) {
    return {
      ok: false,
      status: 503,
      code: "EMAIL_NOT_CONFIGURED",
      message: "Email delivery is not configured.",
    };
  }

  const identifier = deleteOtpIdentifier(user.id);
  const now = new Date();
  const existing = await prisma.verification.findFirst({
    where: { identifier },
    orderBy: { createdAt: "desc" },
  });

  if (
    existing &&
    existing.expiresAt > now &&
    now.getTime() - existing.updatedAt.getTime() <
      ACCOUNT_DELETE_OTP_RESEND_COOLDOWN_MS
  ) {
    return {
      ok: false,
      status: 429,
      code: "TOO_MANY_REQUESTS",
      message: "Please wait a moment before requesting another code.",
    };
  }

  const expiresAt = new Date(
    now.getTime() + ACCOUNT_DELETE_OTP_EXPIRES_IN_SECONDS * 1000,
  );

  // Reuse an unexpired, non-exhausted OTP on resend so a delayed earlier
  // email still works if it arrives after the user requests a resend.
  let reusableOtp: string | null = null;
  if (existing && existing.expiresAt > now) {
    const parsed = parseStoredOtpValue(existing.value);
    if (parsed && parsed.attempts < ACCOUNT_DELETE_OTP_MAX_ATTEMPTS) {
      reusableOtp = decryptDeleteOtp(user.id, parsed.encryptedOtp);
    }
  }

  let otp: string;
  let createdRecordId: string | null = null;

  if (reusableOtp !== null && existing !== null) {
    otp = reusableOtp;
    await prisma.verification.update({
      where: { id: existing.id },
      data: { expiresAt },
    });
  } else {
    otp = generateSixDigitOtp();
    const encryptedOtp = encryptDeleteOtp(user.id, otp);
    createdRecordId = crypto.randomUUID();

    await prisma.$transaction([
      prisma.verification.deleteMany({ where: { identifier } }),
      prisma.verification.create({
        data: {
          id: createdRecordId,
          identifier,
          value: `${encryptedOtp}:0`,
          expiresAt,
        },
      }),
    ]);
  }

  try {
    await sendAccountDeletionOtpEmail({
      to: user.email,
      otp,
      expiresInMinutes: Math.round(ACCOUNT_DELETE_OTP_EXPIRES_IN_SECONDS / 60),
      name: user.name,
    });
    return { ok: true };
  } catch (error) {
    if (createdRecordId !== null) {
      await prisma.verification.deleteMany({ where: { id: createdRecordId } });
    }
    console.error("Failed to send account deletion OTP email", error);
    return {
      ok: false,
      status: 500,
      code: "EMAIL_SEND_FAILED",
      message: "Failed to send verification code. Please try again.",
    };
  }
}

async function deleteCompanionApiUserData(userId: string): Promise<boolean> {
  const { token } = await auth.api.signJWT({
    body: {
      payload: {
        sub: userId,
        scope: INTERNAL_DELETE_USER_SCOPE,
      },
      overrideOptions: {
        jwt: {
          issuer: env.baseURL,
          audience: env.jwtAudience,
          expirationTime: "1m",
        },
      },
    },
  });

  const response = await fetch(
    `${env.companionApiUrl}/internal/users/${encodeURIComponent(userId)}`,
    {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${token}`,
      },
      signal: AbortSignal.timeout(COMPANION_API_TIMEOUT_MS),
    },
  );

  if (!response.ok) {
    console.error(
      `Companion API user deletion failed with status ${response.status}`,
    );
    return false;
  }

  return true;
}

/**
 * Verifies the 6-digit deletion OTP, deletes the user's app data in
 * companion-api first, then deletes the user in eikco-auth and fires a
 * non-blocking confirmation email.
 */
export async function confirmAccountDeletion(
  user: SessionUser,
  rawOtp: string,
): Promise<AccountDeletionResult> {
  const otp = rawOtp.trim();
  if (!/^\d{6}$/.test(otp)) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_OTP",
      message: "Enter the 6-digit code from your email.",
    };
  }

  const identifier = deleteOtpIdentifier(user.id);
  const record = await prisma.verification.findFirst({
    where: { identifier },
    orderBy: { createdAt: "desc" },
  });

  if (!record) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_OTP",
      message: "That code is incorrect. Check your email and try again.",
    };
  }

  if (record.expiresAt <= new Date()) {
    await prisma.verification.deleteMany({ where: { identifier } });
    return {
      ok: false,
      status: 400,
      code: "OTP_EXPIRED",
      message: "That code has expired. Request a new code.",
    };
  }

  const parsed = parseStoredOtpValue(record.value);
  const storedOtp = parsed
    ? decryptDeleteOtp(user.id, parsed.encryptedOtp)
    : null;
  if (!parsed || storedOtp === null) {
    await prisma.verification.deleteMany({ where: { identifier } });
    return {
      ok: false,
      status: 400,
      code: "INVALID_OTP",
      message: "That code is invalid. Request a new code.",
    };
  }

  if (parsed.attempts >= ACCOUNT_DELETE_OTP_MAX_ATTEMPTS) {
    await prisma.verification.deleteMany({ where: { identifier } });
    return {
      ok: false,
      status: 403,
      code: "TOO_MANY_ATTEMPTS",
      message: "Too many incorrect attempts. Request a new code.",
    };
  }

  if (!constantTimeOtpEqual(storedOtp, otp)) {
    const nextAttempts = parsed.attempts + 1;
    if (nextAttempts >= ACCOUNT_DELETE_OTP_MAX_ATTEMPTS) {
      await prisma.verification.deleteMany({ where: { identifier } });
      return {
        ok: false,
        status: 403,
        code: "TOO_MANY_ATTEMPTS",
        message: "Too many incorrect attempts. Request a new code.",
      };
    }

    await prisma.verification.update({
      where: { id: record.id },
      data: { value: `${parsed.encryptedOtp}:${nextAttempts}` },
    });

    return {
      ok: false,
      status: 400,
      code: "INVALID_OTP",
      message: "That code is incorrect. Check your email and try again.",
    };
  }

  // Delete app data in companion-api BEFORE deleting the auth user so a
  // transient API failure never leaves orphaned app data behind.
  try {
    const apiDeleted = await deleteCompanionApiUserData(user.id);
    if (!apiDeleted) {
      return {
        ok: false,
        status: 502,
        code: "APP_DATA_DELETION_FAILED",
        message: "Could not delete your app data. Please try again.",
      };
    }
  } catch (error) {
    console.error("Companion API user deletion request failed", error);
    return {
      ok: false,
      status: 502,
      code: "APP_DATA_DELETION_FAILED",
      message: "Could not reach the app server. Please try again.",
    };
  }

  // Cascade deletes Sessions and Accounts via Prisma schema relations.
  await prisma.$transaction([
    prisma.verification.deleteMany({
      where: {
        identifier: {
          in: [
            identifier,
            `forget-password-otp-${user.email.toLowerCase()}`,
          ],
        },
      },
    }),
    prisma.user.delete({ where: { id: user.id } }),
  ]);

  // Fire-and-forget confirmation email.
  if (isEmailConfigured) {
    void sendAccountDeletedEmail({
      to: user.email,
      name: user.name,
    }).catch((error) => {
      console.error("Failed to send account deleted confirmation email", error);
    });
  }

  return { ok: true };
}

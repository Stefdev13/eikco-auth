import { expo } from "@better-auth/expo";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { bearer, customSession, emailOTP, jwt } from "better-auth/plugins";
import { type SocialProviders } from "better-auth/social-providers";
import { importPKCS8, SignJWT } from "jose";
import { prisma } from "./db";
import {
  isEmailConfigured,
  sendPasswordResetOtpEmail,
  sendPasswordResetSuccessEmail,
} from "./email";
import { env } from "./env";

const PASSWORD_RESET_OTP_EXPIRES_IN_SECONDS = 1800;

const appleClientIds = [
  ...new Set(
    [env.appleServiceId, env.appleBundleId].filter((id) => id !== undefined),
  ),
] as string[];

const appleKeyConfigured = Boolean(
  env.appleTeamId && env.appleKeyId && env.applePrivateKey,
);

if (
  (env.appleTeamId || env.appleKeyId || env.applePrivateKey) &&
  !appleKeyConfigured
) {
  throw new Error(
    "Apple client secret needs APPLE_TEAM_ID, APPLE_KEY_ID, and APPLE_PRIVATE_KEY together",
  );
}

async function appleClientSecret(): Promise<string | undefined> {
  if (
    !appleKeyConfigured ||
    !env.appleTeamId ||
    !env.appleKeyId ||
    !env.applePrivateKey
  ) {
    return undefined;
  }

  const key = await importPKCS8(env.applePrivateKey, "ES256");
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: env.appleKeyId })
    .setIssuer(env.appleTeamId)
    .setSubject(env.appleServiceId ? env.appleServiceId : env.appleBundleId)
    .setAudience("https://appleid.apple.com")
    .setIssuedAt(now)
    .setExpirationTime(now + 180 * 24 * 60 * 60)
    .sign(key);
}

function socialProviders(): SocialProviders {
  const providers: SocialProviders = {
    apple: async () => ({
      clientId: appleClientIds,
      appBundleIdentifier: env.appleBundleId,
      clientSecret: await appleClientSecret(),
      requireEmailVerification: true,
    }),
  };

  if (env.googleClientIds.length > 0) {
    providers.google = {
      clientId:
        env.googleClientIds.length === 1
          ? env.googleClientIds[0]
          : env.googleClientIds,
      clientSecret: env.googleClientSecret,
      requireEmailVerification: true,
    };
  }

  return providers;
}

const devOrigins = env.isDevelopment
  ? [
      "exp://",
      "exp://**",
      "exp://192.168.*.*:*/**",
      "http://localhost:8081",
      "http://127.0.0.1:8081",
    ]
  : [];

export const enabledProviders = {
  email: true,
  google: env.googleClientIds.length > 0,
  apple: true,
};

export const auth = betterAuth({
  appName: "Eikco",
  baseURL: env.baseURL,
  secret: env.secret,
  database: prismaAdapter(prisma, { provider: "postgresql" }),
  trustedOrigins: [
    "eikco://",
    "eikco://*",
    "https://appleid.apple.com",
    ...devOrigins,
  ],
  // ! IF YOU UPDATE THIS CONFIG, ALSO UPDATE THE FORM VALIDATION RULES IN THE APP SIGNUP SCREEN
  // Sign-up stops at the first failure: Zod's email check, then password
  // length. An email that already exists returns
  // USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL because verification is off and
  // auto sign-in stays on. Keep companion-app/lib/signup-validation.ts in
  // step with minPasswordLength, maxPasswordLength, and that email check.
  // Log in uses the same email check and password length.
  // The form also requires a non-blank name and a matching confirmation.
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: false,
    minPasswordLength: 8,
    maxPasswordLength: 128,
    revokeSessionsOnPasswordReset: true,
    onPasswordReset: async ({ user }) => {
      if (!isEmailConfigured) {
        console.warn(
          "Skipping password reset confirmation email: email delivery is not configured.",
        );
        return;
      }

      try {
        await sendPasswordResetSuccessEmail({
          to: user.email,
          name: user.name,
        });
      } catch (error) {
        console.error(
          "Failed to send password reset confirmation email",
          error,
        );
      }
    },
  },
  emailVerification: {
    sendOnSignUp: false,
    sendOnSignIn: false,
    autoSignInAfterVerification: true,
    // Add sendVerificationEmail from ./email once a provider can deliver mail.
  },
  account: {
    encryptOAuthTokens: true,
    accountLinking: {
      enabled: true,
      trustedProviders: ["google", "apple"],
    },
  },
  user: {
    additionalFields: {
      welcomeEmailSentAt: {
        type: "date",
        required: false,
        input: false,
        returned: false,
      },
    },
  },
  socialProviders: socialProviders(),
  plugins: [
    expo(),
    bearer(),
    emailOTP({
      otpLength: 6,
      expiresIn: PASSWORD_RESET_OTP_EXPIRES_IN_SECONDS,
      allowedAttempts: 3,
      storeOTP: "encrypted",
      resendStrategy: "reuse",
      sendVerificationOTP: async ({ email, otp, type }) => {
        if (type !== "forget-password") {
          return;
        }

        if (!isEmailConfigured) {
          throw new Error(
            "Email delivery is not configured. Set AWS_REGION and SES_FROM_EMAIL.",
          );
        }

        const normalizedEmail = email.toLowerCase();
        const user = await prisma.user.findFirst({
          where: {
            email: {
              equals: normalizedEmail,
              mode: "insensitive",
            },
          },
          select: {
            name: true,
            accounts: {
              where: {
                providerId: "credential",
                password: { not: null },
              },
              select: { id: true },
              take: 1,
            },
          },
        });

        // OAuth-only accounts do not have a credential password. Clear the
        // pending OTP without revealing account details to the caller.
        if (!user || user.accounts.length === 0) {
          await prisma.verification.deleteMany({
            where: {
              identifier: `forget-password-otp-${normalizedEmail}`,
            },
          });
          return;
        }

        await sendPasswordResetOtpEmail({
          to: email,
          otp,
          expiresInMinutes: Math.round(
            PASSWORD_RESET_OTP_EXPIRES_IN_SECONDS / 60,
          ),
          name: user.name,
        });
      },
    }),
    customSession(async ({ user, session }) => {
      const credential = await prisma.account.findFirst({
        where: {
          userId: user.id,
          providerId: "credential",
          password: { not: null },
        },
        select: { id: true },
      });

      return {
        user,
        session,
        hasPassword: credential !== null,
      };
    }),
    jwt({
      jwks: {
        keyPairConfig: { alg: "ES256" },
      },
      jwt: {
        issuer: env.baseURL,
        audience: env.jwtAudience,
        expirationTime: "15m",
        definePayload: ({ user }) => ({
          email: user.email,
          name: user.name,
          emailVerified: user.emailVerified,
        }),
      },
    }),
  ],
});

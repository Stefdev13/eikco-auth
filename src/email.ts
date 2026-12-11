import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import { env } from "./env";

export const isEmailConfigured = Boolean(env.awsRegion && env.sesFromEmail);

let sesClient: SESv2Client | null = null;

function getSesClient(): SESv2Client {
  if (!env.awsRegion) {
    throw new Error("AWS_REGION must be set to send email.");
  }

  if (sesClient === null) {
    sesClient = new SESv2Client({
      region: env.awsRegion,
      ...(env.awsAccessKeyId && env.awsSecretAccessKey
        ? {
            credentials: {
              accessKeyId: env.awsAccessKeyId,
              secretAccessKey: env.awsSecretAccessKey,
            },
          }
        : {}),
    });
  }

  return sesClient;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Shared Eikco email shell for HTML messages.
 * Pass pre-escaped HTML for `bodyHtml`.
 */
export function renderEmailLayout(input: {
  heading: string;
  bodyHtml: string;
  footerText?: string;
}): string {
  const footerHtml = input.footerText
    ? `
      <tr>
        <td style="padding:16px 28px;background-color:#F9FFFB;border-top:1px solid #D4E0D8;font-size:12px;line-height:18px;color:#2C4840;">
          ${escapeHtml(input.footerText)}
        </td>
      </tr>`
    : "";

  return `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:24px 16px;background-color:#E7EEE9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#163A31;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;margin:0 auto;background-color:#FFFFFF;border-radius:16px;border:1px solid #D4E0D8;overflow:hidden;">
      <tr>
        <td style="padding:28px 28px 8px 28px;">
          <div style="font-size:20px;font-weight:700;color:#215B4D;letter-spacing:-0.2px;">eikco</div>
        </td>
      </tr>
      <tr>
        <td style="padding:8px 28px 28px 28px;">
          <h1 style="margin:0 0 14px 0;font-size:22px;line-height:28px;font-weight:700;color:#163A31;">${escapeHtml(input.heading)}</h1>
          <div style="font-size:15px;line-height:23px;color:#2C4840;">
            ${input.bodyHtml}
          </div>
        </td>
      </tr>${footerHtml}
    </table>
  </body>
</html>`;
}

/**
 * Sends a transactional email through Amazon SES v2.
 * Never log reset/delete URLs, tokens, or OTP codes passed into email bodies.
 */
export async function sendEmail(input: {
  to: string;
  subject: string;
  text: string;
  html: string;
}): Promise<void> {
  if (!env.sesFromEmail || !env.awsRegion) {
    throw new Error(
      "Email delivery is not configured. Set AWS_REGION and SES_FROM_EMAIL.",
    );
  }

  await getSesClient().send(
    new SendEmailCommand({
      FromEmailAddress: env.sesFromEmail,
      Destination: {
        ToAddresses: [input.to],
      },
      Content: {
        Simple: {
          Subject: {
            Data: input.subject,
            Charset: "UTF-8",
          },
          Body: {
            Text: {
              Data: input.text,
              Charset: "UTF-8",
            },
            Html: {
              Data: input.html,
              Charset: "UTF-8",
            },
          },
        },
      },
    }),
  );
}

/** Sends the one-time welcome email after a user creates an account. */
export async function sendWelcomeEmail(input: {
  to: string;
  name?: string | null;
}): Promise<void> {
  const trimmedName = input.name?.trim() ?? "";
  const greeting = trimmedName.length > 0 ? `Welcome, ${trimmedName}` : "Welcome to Eikco";
  const subject = "Welcome to Eikco";

  const text = [
    greeting + ",",
    "",
    "Your Eikco account is all set up and ready to use.",
    "You can now complete your survey and start tracking your footprint in the app.",
  ].join("\n");

  const html = renderEmailLayout({
    heading: greeting,
    bodyHtml: `
      <p style="margin:0 0 14px 0;">Your Eikco account is all set up and ready to use.</p>
      <p style="margin:0;">You can now complete your survey and start tracking your footprint in the app.</p>
    `,
  });

  await sendEmail({
    to: input.to,
    subject,
    text,
    html,
  });
}

/** Sends a 6-digit one-time verification code to reset a password. */
export async function sendPasswordResetOtpEmail(input: {
  to: string;
  otp: string;
  expiresInMinutes: number;
  name?: string | null;
}): Promise<void> {
  const trimmedName = input.name?.trim() ?? "";
  const greeting = trimmedName.length > 0 ? `Hi ${trimmedName},` : "Hi,";
  const expiryLabel =
    input.expiresInMinutes === 1
      ? "1 minute"
      : `${input.expiresInMinutes} minutes`;
  const subject = "Your Eikco password reset code";

  const text = [
    greeting,
    "",
    "Use the verification code below to reset your Eikco password:",
    "",
    input.otp,
    "",
    `This code expires in ${expiryLabel}.`,
    "",
    "If you didn't request a password reset, you can safely ignore this email.",
  ].join("\n");

  const html = renderEmailLayout({
    heading: "Reset your password",
    bodyHtml: `
      <p style="margin:0 0 14px 0;">${escapeHtml(greeting)}</p>
      <p style="margin:0 0 18px 0;">Use the verification code below in the Eikco app to reset your password. It expires in ${escapeHtml(expiryLabel)}.</p>
      <div style="margin:0 0 18px 0;padding:16px 20px;background-color:#F9FFFB;border:1px solid #D4E0D8;border-radius:12px;text-align:center;font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:28px;line-height:34px;font-weight:700;letter-spacing:8px;color:#163A31;">
        ${escapeHtml(input.otp)}
      </div>
      <p style="margin:0;">For your security, do not share this code with anyone.</p>
    `,
    footerText:
      "If you didn't request a password reset, you can safely ignore this email. Your password will remain unchanged.",
  });

  await sendEmail({
    to: input.to,
    subject,
    text,
    html,
  });
}

/** Sends a confirmation email after a user's password has been reset. */
export async function sendPasswordResetSuccessEmail(input: {
  to: string;
  name?: string | null;
}): Promise<void> {
  const trimmedName = input.name?.trim() ?? "";
  const greeting = trimmedName.length > 0 ? `Hi ${trimmedName},` : "Hi,";
  const subject = "Your Eikco password has been reset";

  const text = [
    greeting,
    "",
    "Your Eikco password has been successfully reset.",
    "For your security, you have been signed out of all active sessions and will need to log in again with your new password.",
    "",
    "If you did not make this change, please reset your password immediately or contact support.",
  ].join("\n");

  const html = renderEmailLayout({
    heading: "Your password has been reset",
    bodyHtml: `
      <p style="margin:0 0 14px 0;">${escapeHtml(greeting)}</p>
      <p style="margin:0 0 14px 0;">Your Eikco password has been successfully reset.</p>
      <p style="margin:0;">For your security, all active sessions have been signed out. You can log back in using your new password.</p>
    `,
    footerText:
      "If you didn't make this change, please reset your password immediately or contact support.",
  });

  await sendEmail({
    to: input.to,
    subject,
    text,
    html,
  });
}

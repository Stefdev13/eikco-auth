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

  const response = await getSesClient().send(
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

  if (env.isDevelopment) {
    console.log(
      `[email] Sent "${input.subject}" via SES (messageId=${response.MessageId ?? "unknown"})`,
    );
  }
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
    "You have been signed out of all active sessions and can log back in with your new password.",
    "",
    "If you did not make this change, please contact Eikco support.",
  ].join("\n");

  const html = renderEmailLayout({
    heading: "Your password has been reset",
    bodyHtml: `
      <p style="margin:0 0 14px 0;">${escapeHtml(greeting)}</p>
      <p style="margin:0 0 14px 0;">Your Eikco password has been successfully reset.</p>
      <p style="margin:0;">All active sessions have been signed out. You can log back in using your new password.</p>
    `,
    footerText:
      "If you didn't make this change, please contact Eikco support.",
  });

  await sendEmail({
    to: input.to,
    subject,
    text,
    html,
  });
}

/** Sends a 6-digit one-time verification code to confirm permanent account deletion. */
export async function sendAccountDeletionOtpEmail(input: {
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
  const subject = "Confirm permanent deletion of your Eikco account";

  const text = [
    greeting,
    "",
    "You requested to permanently delete your Eikco account. This action cannot be undone.",
    "",
    "Enter the verification code below in the Eikco app to confirm:",
    "",
    input.otp,
    "",
    `This code expires in ${expiryLabel}.`,
    "",
    "Once confirmed, the following will be permanently deleted and cannot be recovered:",
    "- Your Eikco profile and all survey answers",
    "- Your login credentials, connected sign-in methods, and all active sessions",
    "- Any payment history and paid access (if you paid for the app, you will need to pay again on a new account)",
    "",
    "If you didn't request this, ignore this email and consider changing your password right away. Do not share this code with anyone.",
  ].join("\n");

  const html = renderEmailLayout({
    heading: "Confirm permanent account deletion",
    bodyHtml: `
      <p style="margin:0 0 14px 0;">${escapeHtml(greeting)}</p>
      <p style="margin:0 0 18px 0;">You requested to <strong>permanently delete</strong> your Eikco account. This action cannot be undone. Enter the code below in the Eikco app to confirm (valid for ${escapeHtml(expiryLabel)}):</p>
      <div style="margin:0 0 18px 0;padding:16px 20px;background-color:#FFF5F5;border:1px solid #F3C4C4;border-radius:12px;text-align:center;font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:28px;line-height:34px;font-weight:700;letter-spacing:8px;color:#8F1D1D;">
        ${escapeHtml(input.otp)}
      </div>
      <div style="margin:0 0 16px 0;padding:14px 16px;background-color:#FFF5F5;border:1px solid #F3C4C4;border-radius:12px;font-size:14px;line-height:21px;color:#163A31;">
        <div style="font-weight:700;color:#8F1D1D;margin:0 0 6px 0;">Once confirmed, you will permanently lose:</div>
        <ul style="margin:0;padding-left:18px;">
          <li style="margin:0 0 4px 0;">Your Eikco profile and all survey answers</li>
          <li style="margin:0 0 4px 0;">Your login credentials, connected sign-in methods, and active sessions</li>
          <li style="margin:0;">Any payment history and paid access — if you paid for the app, you will need to pay again on a new account</li>
        </ul>
      </div>
      <p style="margin:0;">For your security, never share this code with anyone.</p>
    `,
    footerText:
      "If you didn't request to delete your account, you can safely ignore this email and consider changing your password. Your account will stay active unless this code is entered.",
  });

  await sendEmail({
    to: input.to,
    subject,
    text,
    html,
  });
}

/** Sends a confirmation email after a user's account has been permanently deleted. */
export async function sendAccountDeletedEmail(input: {
  to: string;
  name?: string | null;
}): Promise<void> {
  const trimmedName = input.name?.trim() ?? "";
  const greeting = trimmedName.length > 0 ? `Hi ${trimmedName},` : "Hi,";
  const subject = "Your Eikco account has been deleted";

  const text = [
    greeting,
    "",
    "Your Eikco account and all associated app data have been permanently deleted.",
    "You have been signed out on all devices.",
    "",
    "Thank you for trying Eikco. You're welcome to create a new account anytime.",
  ].join("\n");

  const html = renderEmailLayout({
    heading: "Your account has been deleted",
    bodyHtml: `
      <p style="margin:0 0 14px 0;">${escapeHtml(greeting)}</p>
      <p style="margin:0 0 14px 0;">Your Eikco account and all associated app data have been permanently deleted.</p>
      <p style="margin:0;">You have been signed out on all devices. If you ever want to come back, you’re always welcome to create a new account.</p>
    `,
    footerText:
      "This is a final confirmation that your Eikco account has been permanently removed.",
  });

  await sendEmail({
    to: input.to,
    subject,
    text,
    html,
  });
}

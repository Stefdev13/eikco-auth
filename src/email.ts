/**
 * Verification and password-reset delivery.
 * Nothing calls this yet. When a provider exists, pass it from src/auth.ts:
 *   sendResetPassword: async ({ user, url }) => sendAuthEmail({ to: user.email, url, kind: "reset" })
 *   sendVerificationEmail: async ({ user, url }) => sendAuthEmail({ to: user.email, url, kind: "verification" })
 * Do not log the link: it is a credential.
 */
export async function sendAuthEmail(input: {
  to: string;
  url: string;
  kind: "verification" | "reset";
}): Promise<void> {
  console.warn(
    `Auth email not sent (${input.kind}) to ${input.to}. No email provider is configured.`,
  );
  throw new Error("Email delivery is not configured.");
}

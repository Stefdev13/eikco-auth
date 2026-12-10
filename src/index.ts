import { Hono } from "hono";
import { cors } from "hono/cors";
import { auth, enabledProviders } from "./auth";
import { prisma } from "./db";
import { isEmailConfigured, sendWelcomeEmail } from "./email";
import { env } from "./env";

const app = new Hono({ strict: false });

function isAllowedOrigin(origin: string): boolean {
  if (origin.startsWith("eikco://")) {
    return true;
  }

  if (!env.isDevelopment) {
    return false;
  }

  return (
    origin === "http://localhost:8081" ||
    origin === "http://127.0.0.1:8081" ||
    origin.startsWith("exp://")
  );
}

app.use(
  "/api/*",
  cors({
    origin: (origin) => (isAllowedOrigin(origin) ? origin : null),
    allowHeaders: ["Content-Type", "Authorization"],
    allowMethods: ["GET", "POST", "OPTIONS"],
    exposeHeaders: ["set-auth-token", "set-auth-jwt"],
    credentials: true,
    maxAge: 600,
  }),
);

app.on(["POST", "GET"], "/api/auth/*", (c) => auth.handler(c.req.raw));

app.post("/api/emails/welcome", async (c) => {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  if (!isEmailConfigured) {
    return c.json({ error: "Email delivery is not configured" }, 503);
  }

  const claimedAt = new Date();
  const claimed = await prisma.user.updateMany({
    where: {
      id: session.user.id,
      welcomeEmailSentAt: null,
    },
    data: {
      welcomeEmailSentAt: claimedAt,
    },
  });

  if (claimed.count === 0) {
    return c.json({ sent: false, alreadySent: true });
  }

  try {
    await sendWelcomeEmail({
      to: session.user.email,
      name: session.user.name,
    });
    return c.json({ sent: true, alreadySent: false });
  } catch (error) {
    await prisma.user.updateMany({
      where: {
        id: session.user.id,
        welcomeEmailSentAt: claimedAt,
      },
      data: {
        welcomeEmailSentAt: null,
      },
    });
    console.error("Failed to send welcome email", error);
    return c.json({ error: "Failed to send welcome email" }, 500);
  }
});

app.get("/", (c) =>
  c.json({
    ok: true,
    providers: enabledProviders,
    email: isEmailConfigured,
  }),
);

export default {
  port: env.port,
  fetch: app.fetch,
};

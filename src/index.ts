import { Hono } from "hono";
import { cors } from "hono/cors";
import { auth, enabledProviders } from "./auth";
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
  "/api/auth/*",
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

app.get("/", (c) =>
  c.json({
    ok: true,
    providers: enabledProviders,
  }),
);

export default {
  port: env.port,
  fetch: app.fetch,
};

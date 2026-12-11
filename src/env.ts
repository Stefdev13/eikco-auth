function optional(name: string): string | undefined {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  const value = raw.trim();
  return value ? value : undefined;
}

function required(name: string): string {
  const value = optional(name);
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
}

function filled(values: Array<string | undefined>): string[] {
  const ids: string[] = [];
  for (const value of values) {
    if (value !== undefined) ids.push(value);
  }
  return ids;
}

const configuredBaseURL = optional("BETTER_AUTH_URL");
const baseURL = configuredBaseURL
  ? configuredBaseURL
  : "http://localhost:3000";
const url = new URL(baseURL);
const configuredPort = optional("PORT");
const jwtAudience = optional("JWT_AUDIENCE");
const companionApiUrl = (
  optional("COMPANION_API_URL") ?? "http://localhost:5007"
).replace(/\/+$/, "");
const applePrivateKey = optional("APPLE_PRIVATE_KEY");
const appleBundleId = optional("APPLE_APP_BUNDLE_IDENTIFIER");

export const env = {
  databaseUrl: required("DATABASE_URL"),
  secret: required("BETTER_AUTH_SECRET"),
  baseURL,
  port: Number(configuredPort ? configuredPort : url.port || 3000),
  jwtAudience: jwtAudience ? jwtAudience : "companion-api",
  companionApiUrl,
  googleClientIds: filled([
    optional("GOOGLE_WEB_CLIENT_ID"),
    optional("GOOGLE_IOS_CLIENT_ID"),
    optional("GOOGLE_ANDROID_CLIENT_ID"),
  ]),
  googleClientSecret: optional("GOOGLE_CLIENT_SECRET"),
  appleServiceId: optional("APPLE_CLIENT_ID"),
  appleTeamId: optional("APPLE_TEAM_ID"),
  appleKeyId: optional("APPLE_KEY_ID"),
  applePrivateKey: applePrivateKey
    ? applePrivateKey.replace(/\\n/g, "\n")
    : undefined,
  appleBundleId: appleBundleId ? appleBundleId : "eikco.companion.app",
  awsRegion: optional("AWS_REGION"),
  awsAccessKeyId: optional("AWS_ACCESS_KEY_ID"),
  awsSecretAccessKey: optional("AWS_SECRET_ACCESS_KEY"),
  sesFromEmail: optional("SES_FROM_EMAIL"),
  // Closed unless this process is Bun and NODE_ENV is exactly "development".
  // An unset NODE_ENV stays closed, including a deploy that forgot to set it.
  isDevelopment:
    process.versions.bun !== undefined &&
    process.env.NODE_ENV === "development",
};

if (!Number.isInteger(env.port) || env.port < 1) {
  throw new Error("PORT must be a positive integer");
}

if (Boolean(env.awsAccessKeyId) !== Boolean(env.awsSecretAccessKey)) {
  throw new Error(
    "AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY must be set together",
  );
}

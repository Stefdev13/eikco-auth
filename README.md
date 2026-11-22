# Auth server

Better Auth on Bun and Hono. It owns sign-in for the Expo app. The .NET API will later trust the JWTs this server signs. It does not read or write the app database (`eikco_dev`).

Postgres is the instance from `companion-api/docker-compose.yaml`. This service uses a second database, `eikco_auth`.

## Run

Start Postgres, then:

```sh
bun install
cp .env.example .env   # then set BETTER_AUTH_SECRET
bun run db:create
bunx prisma migrate deploy
bun run dev
```

The server listens on `http://localhost:3000`.

## How a login works

Email and password sign-up and sign-in are on. Google and Apple are ID-token sign-in: the Expo app shows the system account sheet, gets an ID token, and posts it here. This server checks that token. It does not send the user out to a browser.

There are two tokens:

1. A session token, returned in the `set-auth-token` response header. The phone stores it and sends `Authorization: Bearer <session token>` to this server. That is the session. It is not a browser cookie.
2. A JWT from `GET /api/auth/token`, using that session token. The phone sends this JWT to the .NET API. It expires after 15 minutes. The API checks it with the public keys at `GET /api/auth/jwks`. Signing out deletes the session. A JWT that was already issued stays valid until it expires.

JWT checks for the API, once it is wired up:

- Algorithm: ES256
- Issuer: `BETTER_AUTH_URL` (`http://localhost:3000` in development)
- Audience: `JWT_AUDIENCE` (`companion-api`)
- `sub`: Better Auth user id
- Also included: `email`, `name`, `emailVerified`

Google stays off until at least one Google client id is set. Apple ID tokens are checked against `APPLE_APP_BUNDLE_IDENTIFIER`, which defaults to `eikco.companion.app`. The Apple private key is only needed if a browser code flow is added later.

A Google or Apple sign-in with the same verified email joins the existing password user. Apple Hide My Email uses a private relay address, so that sign-in will not match a different password email.

Email verification and password reset are not active. `src/email.ts` is the place to send those links once a provider exists, and `src/auth.ts` notes where to pass that function in. Sign-up does not require a verified email. Until then, the reset endpoint reports that reset is not enabled.

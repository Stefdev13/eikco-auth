import { SQL } from "bun";

const databaseName = "eikco_auth";
const adminUrl =
  process.env.POSTGRES_ADMIN_URL ??
  "postgresql://eikcodb:totallysecurepassword@localhost:5432/eikco_dev";

const sql = new SQL(adminUrl);

try {
  const existing = await sql`SELECT 1 FROM pg_database WHERE datname = ${databaseName}`;
  if (existing.length > 0) {
    console.log(`${databaseName} already exists`);
  } else {
    await sql.unsafe(`CREATE DATABASE ${databaseName}`);
    console.log(`Created ${databaseName}`);
  }
} finally {
  await sql.close();
}

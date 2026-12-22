import { getDb } from "@/db";
import { seed } from "@/db/seed";

// Applies migrations, then loads the dataset. Safe to run again.
const url = process.env.DATABASE_URL;
if (url) {
  const { Client } = await import("pg");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const { migrate } = await import("drizzle-orm/node-postgres/migrator");
  const client = new Client({ connectionString: url });
  await client.connect();
  await migrate(drizzle(client), { migrationsFolder: "./drizzle/pg" });
  await client.end();
}
console.log("Seeded", await seed(await getDb()));
process.exit(0);

import "dotenv/config";
import pg from "pg";

console.log("DATABASE_URL loaded:", Boolean(process.env.DATABASE_URL));

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 10000
});

try {
  const result = await pool.query("SELECT NOW() AS server_time");
  console.log("SUCCESS: Neon PostgreSQL connected!");
  console.log("Server time:", result.rows[0].server_time);
} catch (error) {
  console.log("Error name:", error.name);
  console.log("Error code:", error.code);
  console.log("Error message:", JSON.stringify(error.message));
  console.log("Error syscall:", error.syscall);
  console.log("Error cause:", error.cause?.message);
} finally {
  await pool.end();
}

import "dotenv/config";
import { Pool } from "pg";
import { getScanningHubConfigFromEnv } from "./config.js";
import { ensureScanningSchema } from "./db.js";
import { ScanOutboxPublisher } from "./outbox.js";

const config = getScanningHubConfigFromEnv();
const pool = new Pool({ connectionString: config.databaseUrl });
await ensureScanningSchema(pool, config.schemaName);

const outbox = new ScanOutboxPublisher({
    pool,
    schemaName: config.schemaName,
    onError: (err) => console.error("Scanning Hub outbox error:", err)
});

console.log("Starting Scanning Hub Outbox Publisher...");
outbox.start();

async function shutdown(): Promise<void> {
    await outbox.close();
    await pool.end();
    process.exit(0);
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

import "dotenv/config";
import { Pool } from "pg";
import { createScanningHubApp } from "./app.js";
import { getScanningHubConfigFromEnv } from "./config.js";
import { ensureScanningSchema } from "./db.js";

const config = getScanningHubConfigFromEnv();
const pool = new Pool({ connectionString: config.databaseUrl });
await ensureScanningSchema(pool, config.schemaName);

const { app, storage } = createScanningHubApp({ config, pool });
await storage.ensureBucket();

const server = app.listen(config.port, () => {
    console.log(
        `Scanning Hub Simulator running on port ${config.port} (bucket=${storage.bucket}, defaultOutcome=${config.defaultOutcome})`
    );
});

async function shutdown(): Promise<void> {
    storage.close();
    await pool.end();
    server.close(() => {
        process.exit(0);
    });
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

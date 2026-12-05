import "dotenv/config";
import { getSchemaFromConnectionString, prisma } from "../lib/prisma.js";
import { ResultPublisher } from "./resultPublisher.js";

const dbUrl = process.env["DATABASE_URL"];
const schemaName = dbUrl ? getSchemaFromConnectionString(dbUrl) : "evaluation";

const resultPublisher = new ResultPublisher({
    prisma,
    schemaName,
    onError: (error) => {
        console.error("Result publisher error:", error);
    }
});

console.log("Starting Evaluation Service Result Publisher...");
resultPublisher.start();

async function shutdown(): Promise<void> {
    console.log("Shutting down Result Publisher...");
    await resultPublisher.stop();
    await prisma.$disconnect();
    process.exit(0);
}

process.on("SIGINT", () => {
    void shutdown();
});

process.on("SIGTERM", () => {
    void shutdown();
});

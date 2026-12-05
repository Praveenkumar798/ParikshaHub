import "dotenv/config";
import { getSchemaFromConnectionString, prisma } from "../lib/prisma.js";
import { ExamOutboxPublisher } from "./outboxPublisher.js";

const dbUrl = process.env["DATABASE_URL"];
const schemaName = dbUrl ? getSchemaFromConnectionString(dbUrl) : "examination";

const outboxPublisher = new ExamOutboxPublisher({
    prisma,
    schemaName,
    onError: (error) => {
        console.error("Examination Outbox publisher poll error:", error);
    }
});

console.log("Starting Examination Service Outbox Publisher...");
outboxPublisher.start();

async function shutdown(): Promise<void> {
    console.log("Shutting down Examination Outbox Publisher...");
    await outboxPublisher.close();
    await prisma.$disconnect();
    process.exit(0);
}

process.on("SIGINT", () => {
    void shutdown();
});

process.on("SIGTERM", () => {
    void shutdown();
});

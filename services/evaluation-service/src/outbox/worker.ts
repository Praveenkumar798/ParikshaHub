import "dotenv/config";
import { getSchemaFromConnectionString, prisma } from "../lib/prisma.js";
import { EvaluationOutboxPublisher } from "./outboxPublisher.js";

const dbUrl = process.env["DATABASE_URL"];
const schemaName = dbUrl ? getSchemaFromConnectionString(dbUrl) : "evaluation";

const outboxPublisher = new EvaluationOutboxPublisher({
    prisma,
    schemaName,
    onError: (error) => {
        console.error("Evaluation Outbox publisher poll error:", error);
    }
});

console.log("Starting Evaluation Service Outbox Publisher...");
outboxPublisher.start();

async function shutdown(): Promise<void> {
    console.log("Shutting down Evaluation Outbox Publisher...");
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

import "dotenv/config";
import { prisma } from "../lib/prisma.js";
import { OutboxPublisher } from "./outboxPublisher.js";

const outboxPublisher = new OutboxPublisher({
    prisma,
    onError: (error) => {
        console.error("Outbox publisher poll error:", error);
    }
});

console.log("Starting Application Service Outbox Publisher...");
outboxPublisher.start();

async function shutdown(): Promise<void> {
    console.log("Shutting down Outbox Publisher...");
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

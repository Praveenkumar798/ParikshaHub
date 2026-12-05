import "dotenv/config";
import { createEvaluationApp } from "./app.js";
import { prisma } from "./lib/prisma.js";

const PORT = Number(process.env["PORT"]) || 4003;
const app = createEvaluationApp({ prisma });

const server = app.listen(PORT, () => {
    console.log(`Evaluation Service running on port ${PORT}`);
});

async function shutdown(): Promise<void> {
    await prisma.$disconnect();
    server.close();
}

process.on("SIGINT", () => {
    void shutdown();
});

process.on("SIGTERM", () => {
    void shutdown();
});

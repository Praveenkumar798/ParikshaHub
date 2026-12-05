import "dotenv/config";
import { createExaminationApp } from "./app.js";
import { prisma } from "./lib/prisma.js";

const PORT = Number(process.env["PORT"]) || 4002;
const app = createExaminationApp({ prisma });

const server = app.listen(PORT, () => {
    console.log(`Examination Service running on port ${PORT}`);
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

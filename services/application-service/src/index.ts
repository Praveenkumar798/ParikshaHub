import "dotenv/config";
import { createApp } from "./app.js";
import { prisma } from "./lib/prisma.js";

const PORT = Number(process.env["PORT"]) || 4000;
const app = createApp({ prisma });

const server = app.listen(PORT, () => {
    console.log(`Application Service running on port ${PORT}`);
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

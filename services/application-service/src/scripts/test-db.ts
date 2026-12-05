import { prisma, verifyDatabaseConnection } from "../lib/prisma.js";

async function main(): Promise<void> {
    try {
        await verifyDatabaseConnection();
        const result = await prisma.$queryRaw<Array<{ current_database: string; current_user: string }>>`
            SELECT current_database(), current_user
        `;
        console.log("Database connection successful:", result[0]);
    } catch (error) {
        console.error("Database connection failed:", error);
        process.exitCode = 1;
    } finally {
        await prisma.$disconnect();
    }
}

void main();


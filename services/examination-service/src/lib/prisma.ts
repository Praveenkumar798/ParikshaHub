import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "../generated/prisma/client.js";

export function getSchemaFromConnectionString(connectionString: string): string {
    try {
        const url = new URL(connectionString);
        return url.searchParams.get("schema")?.trim() || "examination";
    } catch {
        return "examination";
    }
}

export function createPrismaClient(connectionString = process.env["DATABASE_URL"]): PrismaClient {
    if (!connectionString) {
        throw new Error("DATABASE_URL environment variable is not set");
    }

    const schema = getSchemaFromConnectionString(connectionString);
    const adapter = new PrismaPg({ connectionString }, { schema });
    return new PrismaClient({ adapter });
}

const globalForPrisma = globalThis as unknown as {
    prisma?: PrismaClient;
};

export const prisma = globalForPrisma.prisma ?? createPrismaClient();

if (process.env["NODE_ENV"] !== "production") {
    globalForPrisma.prisma = prisma;
}

export async function verifyDatabaseConnection(client: PrismaClient = prisma): Promise<void> {
    await client.$queryRaw`SELECT 1`;
}

export function isPrismaUniqueConstraintError(error: unknown): boolean {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
        return error.code === "P2002";
    }
    return (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        (error as { code?: unknown }).code === "P2002"
    );
}

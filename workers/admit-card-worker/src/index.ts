import "dotenv/config";
import { AdmitCardWorker } from "./worker.js";

const worker = new AdmitCardWorker({
    onError: (error) => {
        console.error("Admit Card Worker processing error:", error);
    }
});

console.log("Starting ParikshaHub Admit Card Worker...");
await worker.start();
console.log("Admit Card Worker listening for AdmitCardGenerationRequested events.");

async function shutdown(): Promise<void> {
    console.log("Shutting down Admit Card Worker...");
    await worker.close();
    process.exit(0);
}

process.on("SIGINT", () => {
    void shutdown();
});

process.on("SIGTERM", () => {
    void shutdown();
});

import "dotenv/config";
import { AllocationWorker } from "./worker.js";

const worker = new AllocationWorker({
    onError: (error) => {
        console.error("Allocation Worker processing error:", error);
    }
});

console.log("Starting ParikshaHub Allocation Worker...");
await worker.start();
console.log("Allocation Worker listening for PaymentCompleted events.");

async function shutdown(): Promise<void> {
    console.log("Shutting down Allocation Worker...");
    await worker.close();
    process.exit(0);
}

process.on("SIGINT", () => {
    void shutdown();
});

process.on("SIGTERM", () => {
    void shutdown();
});

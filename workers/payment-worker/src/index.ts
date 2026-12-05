import "dotenv/config";
import { PaymentWorker } from "./worker.js";

const worker = new PaymentWorker({
    onError: (error) => {
        console.error("Payment Worker processing error:", error);
    }
});

console.log("Starting ParikshaHub Payment Worker...");
await worker.start();
console.log("Payment Worker listening for PaymentRequested events.");

async function shutdown(): Promise<void> {
    console.log("Shutting down Payment Worker...");
    await worker.close();
    process.exit(0);
}

process.on("SIGINT", () => {
    void shutdown();
});

process.on("SIGTERM", () => {
    void shutdown();
});

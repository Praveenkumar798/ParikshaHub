import "dotenv/config";
import { ScoringWorker } from "./worker.js";

const worker = new ScoringWorker({
    onError: (error) => {
        console.error("Scoring Worker processing error:", error);
    }
});

console.log("Starting ParikshaHub Scoring Worker...");
await worker.start();
console.log("Scoring Worker listening for AnswerSheetUploaded events.");

async function shutdown(): Promise<void> {
    console.log("Shutting down Scoring Worker...");
    await worker.close();
    process.exit(0);
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

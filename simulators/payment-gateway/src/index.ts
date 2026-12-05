import "dotenv/config";
import { createSimulatorApp } from "./app.js";

const { app, config } = createSimulatorApp();

const server = app.listen(config.port, () => {
    console.log(
        `Payment Gateway Simulator running on port ${config.port} (defaultOutcome=${config.defaultOutcome}, delayMs=${config.delayMs})`
    );
});

function shutdown(): void {
    server.close(() => {
        process.exit(0);
    });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

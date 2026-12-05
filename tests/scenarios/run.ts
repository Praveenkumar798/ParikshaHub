import { ensureTestInfrastructureReady, type TestDbUrls } from "./helpers/env.js";
import { runScenario1 } from "./scenario1.js";
import { runScenario2 } from "./scenario2.js";
import { runScenario4 } from "./scenario4.js";
import { runScenario7 } from "./scenario7.js";
import { runScenario10 } from "./scenario10.js";

type ScenarioId = "1" | "2" | "4" | "7" | "10";

interface ScenarioDefinition {
    id: ScenarioId;
    title: string;
    run: (urls: TestDbUrls) => Promise<string>;
}

const SCENARIOS: ScenarioDefinition[] = [
    { id: "1", title: "Scenario 1 — Payment callback failure and duplication", run: runScenario1 },
    { id: "2", title: "Scenario 2 — Large-scale deterministic allocation (scaled-down local)", run: runScenario2 },
    { id: "4", title: "Scenario 4 — Admit-card worker crash and recovery", run: runScenario4 },
    { id: "7", title: "Scenario 7 — Interrupted and duplicated scanning upload", run: runScenario7 },
    { id: "10", title: "Scenario 10 — Revised answer key and re-scoring", run: runScenario10 }
];

async function main(): Promise<void> {
    const arg = (process.argv[2] ?? "all").trim().toLowerCase();
    const selected =
        arg === "all" ? SCENARIOS : SCENARIOS.filter((s) => s.id === arg);

    if (selected.length === 0) {
        console.error(`Unknown scenario "${arg}". Valid options: 1, 2, 4, 7, 10, all`);
        process.exitCode = 1;
        return;
    }

    const urls = await ensureTestInfrastructureReady();
    let failed = 0;

    console.log("============================================================");
    console.log(`ParikshaHub E2E Scenario Runner (${arg === "all" ? "ALL 5 REQUIRED SCENARIOS" : `Scenario ${arg}`})`);
    console.log("============================================================");

    for (const scenario of selected) {
        const started = Date.now();
        try {
            const summary = await scenario.run(urls);
            const elapsed = Date.now() - started;
            console.log(`PASS | ${scenario.title} (${elapsed}ms)`);
            console.log(`     -> ${summary}`);
        } catch (error) {
            failed += 1;
            const elapsed = Date.now() - started;
            console.error(`FAIL | ${scenario.title} (${elapsed}ms)`);
            console.error(error);
        }
    }

    console.log("============================================================");
    console.log(`Summary: ${selected.length - failed}/${selected.length} passed, ${failed} failed`);
    console.log("============================================================");

    if (failed > 0) {
        process.exitCode = 1;
    }
}

void main();

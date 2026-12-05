export type SimulatorDefaultOutcome = "SUCCESS" | "FAIL" | "RANDOM";

export interface SimulatorConfig {
    port: number;
    defaultOutcome: SimulatorDefaultOutcome;
    failureRate: number;
    delayMs: number;
}

export function getSimulatorConfigFromEnv(
    env: Record<string, string | undefined> = process.env,
    overrides: Partial<SimulatorConfig> = {}
): SimulatorConfig {
    const portRaw = env["PORT"]?.trim();
    const parsedPort = portRaw ? Number.parseInt(portRaw, 10) : 4101;
    const port = overrides.port ?? (Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : 4101);

    const outcomeRaw = env["SIMULATOR_DEFAULT_OUTCOME"]?.trim().toUpperCase();
    const defaultOutcome: SimulatorDefaultOutcome =
        overrides.defaultOutcome ??
        (outcomeRaw === "SUCCESS" || outcomeRaw === "FAIL" || outcomeRaw === "RANDOM" ? outcomeRaw : "SUCCESS");

    const failureRateRaw = env["SIMULATOR_FAILURE_RATE"]?.trim();
    const parsedRate = failureRateRaw ? Number.parseFloat(failureRateRaw) : 0;
    const failureRate =
        overrides.failureRate ?? (!Number.isNaN(parsedRate) && parsedRate >= 0 && parsedRate <= 1 ? parsedRate : 0);

    const delayRaw = env["SIMULATOR_DELAY_MS"]?.trim();
    const parsedDelay = delayRaw ? Number.parseInt(delayRaw, 10) : 50;
    const delayMs = overrides.delayMs ?? (Number.isInteger(parsedDelay) && parsedDelay >= 0 ? parsedDelay : 50);

    return {
        port,
        defaultOutcome,
        failureRate,
        delayMs
    };
}

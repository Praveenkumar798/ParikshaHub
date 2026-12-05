import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { createSimulatorApp } from "../src/app.js";

let server: Server;
let baseUrl: string;

before(async () => {
    const { app } = createSimulatorApp({
        config: {
            defaultOutcome: "SUCCESS",
            failureRate: 0,
            delayMs: 15
        }
    });

    await new Promise<void>((resolve) => {
        server = app.listen(0, () => {
            const addr = server.address() as AddressInfo;
            baseUrl = `http://127.0.0.1:${addr.port}`;
            resolve();
        });
    });
});

after(async () => {
    if (server) {
        await new Promise<void>((resolve, reject) => {
            server.close((err) => (err ? reject(err) : resolve()));
        });
    }
});

test("GET /health returns simulator status", async () => {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    const json = (await res.json()) as { success: boolean; service: string };
    assert.equal(json.success, true);
    assert.equal(json.service, "payment-gateway-simulator");
});

test("1. Successful simulated payment generates unique transactionRef", async () => {
    const paymentId = randomUUID();
    const applicationId = randomUUID();
    const idempotencyKey = `sim-ok-${randomUUID()}`;

    const res = await fetch(`${baseUrl}/api/payments/process`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
            paymentId,
            applicationId,
            amountInPaise: 50000,
            currency: "INR",
            idempotencyKey
        })
    });

    assert.equal(res.status, 200);
    const json = (await res.json()) as {
        success: boolean;
        idempotent: boolean;
        status: string;
        transactionRef?: string;
    };
    assert.equal(json.success, true);
    assert.equal(json.idempotent, false);
    assert.equal(json.status, "COMPLETED");
    assert.ok(json.transactionRef?.startsWith("PGW-"));
});

test("2. Failed simulated payment returns FAILED status with reason and errorCode", async () => {
    const res = await fetch(`${baseUrl}/api/payments/process`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
            paymentId: randomUUID(),
            applicationId: randomUUID(),
            amountInPaise: 50000,
            currency: "INR",
            idempotencyKey: `sim-fail-${randomUUID()}`,
            simulatedOutcome: "FAIL",
            failureReason: "Card declined by issuer",
            failureCode: "ISSUER_DECLINED"
        })
    });

    assert.equal(res.status, 200);
    const json = (await res.json()) as {
        success: boolean;
        status: string;
        reason?: string;
        errorCode?: string;
        transactionRef?: string;
    };
    assert.equal(json.success, false);
    assert.equal(json.status, "FAILED");
    assert.equal(json.reason, "Card declined by issuer");
    assert.equal(json.errorCode, "ISSUER_DECLINED");
    assert.equal(json.transactionRef, undefined);
});

test("3. Duplicate gateway request with same idempotencyKey returns cached result and rejects conflicting paymentId", async () => {
    const paymentId = randomUUID();
    const applicationId = randomUUID();
    const idempotencyKey = `sim-idem-${randomUUID()}`;

    const firstRes = await fetch(`${baseUrl}/api/payments/process`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
            paymentId,
            applicationId,
            amountInPaise: 75000,
            currency: "INR",
            idempotencyKey
        })
    });
    assert.equal(firstRes.status, 200);
    const firstJson = (await firstRes.json()) as { transactionRef: string; idempotent: boolean };
    assert.equal(firstJson.idempotent, false);

    // Concurrent/duplicate replay for same paymentId + idempotencyKey
    const replayRes = await fetch(`${baseUrl}/api/payments/process`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
            paymentId,
            applicationId,
            amountInPaise: 75000,
            currency: "INR",
            idempotencyKey
        })
    });
    assert.equal(replayRes.status, 200);
    const replayJson = (await replayRes.json()) as { transactionRef: string; idempotent: boolean };
    assert.equal(replayJson.idempotent, true);
    assert.equal(replayJson.transactionRef, firstJson.transactionRef);

    // Same idempotencyKey with different paymentId -> 409 Conflict
    const conflictRes = await fetch(`${baseUrl}/api/payments/process`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
            paymentId: randomUUID(),
            applicationId,
            amountInPaise: 75000,
            currency: "INR",
            idempotencyKey
        })
    });
    assert.equal(conflictRes.status, 409);
});

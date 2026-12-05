import assert from "node:assert/strict";
import test from "node:test";
import { createCorsOriginValidator, getAllowedCorsOrigins } from "../src/http/cors.js";

test("getAllowedCorsOrigins excludes wildcards and defaults cleanly", () => {
    assert.deepEqual(getAllowedCorsOrigins(undefined), [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
        "http://127.0.0.1:4173"
    ]);
    assert.deepEqual(getAllowedCorsOrigins("*"), [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
        "http://127.0.0.1:4173"
    ]);
    assert.deepEqual(getAllowedCorsOrigins("https://parikshahub-demo.onrender.com, http://localhost:5173"), [
        "https://parikshahub-demo.onrender.com",
        "http://localhost:5173"
    ]);
});

test("createCorsOriginValidator allows configured origins and server-to-server calls, rejects others", () => {
    const validate = createCorsOriginValidator(["https://parikshahub-demo.onrender.com"]);

    let allowedSameServer: boolean | undefined;
    validate(undefined, (err, allow) => {
        assert.equal(err, null);
        allowedSameServer = allow;
    });
    assert.equal(allowedSameServer, true);

    let allowedConfigured: boolean | undefined;
    validate("https://parikshahub-demo.onrender.com", (err, allow) => {
        assert.equal(err, null);
        allowedConfigured = allow;
    });
    assert.equal(allowedConfigured, true);

    let rejectedOther: boolean | undefined;
    validate("https://untrusted.example.com", (err, allow) => {
        assert.equal(err, null);
        rejectedOther = allow;
    });
    assert.equal(rejectedOther, false);
});

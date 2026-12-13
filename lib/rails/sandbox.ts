// A rail that behaves like a mobile money provider without moving real money.
// Used on test deployments (SANDBOX_MODE=true). Test numbers:
//   ending in 0000 -> the provider refuses (failed)
//   ending in 1111 -> stays pending until a status check, then succeeds
//   anything else  -> succeeds at once
import type { RailAdapter, RailRequest, RailResult, RailStatusQuery } from "./types.ts";

function answer(req: { msisdn: string; operationId: string }): RailResult {
    if (req.msisdn.endsWith("0000")) {
        return { status: "failed", externalRef: `SBX-${req.operationId}`, providerStatus: "FAILED", failureReason: "Test number that always fails" };
    }
    if (req.msisdn.endsWith("1111")) {
        return { status: "pending", externalRef: `SBX-${req.operationId}`, providerStatus: "PENDING" };
    }
    return { status: "succeeded", externalRef: `SBX-${req.operationId}`, providerStatus: "SUCCESSFUL" };
}

export function createSandboxRail(enabled: boolean): RailAdapter {
    return {
        provider: "sandbox",
        displayName: "Sandbox mobile money (test only)",
        currencies: ["XAF"],
        supports: { collection: true, payout: true },
        missingConfig: () => (enabled ? [] : ["SANDBOX_MODE"]),
        unavailableReason: enabled ? undefined : "Only on test deployments",
        async requestCollection(req: RailRequest) {
            return answer(req);
        },
        async sendPayout(req: RailRequest) {
            return answer(req);
        },
        async getStatus(query: RailStatusQuery) {
            return { status: "succeeded", externalRef: query.externalRef ?? `SBX-${query.operationId}`, providerStatus: "SUCCESSFUL" };
        },
    };
}

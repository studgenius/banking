// Provider callbacks (MTN MoMo, Orange Money). The body is never trusted:
// a callback only makes us ask the provider for the operation's real status.
// The operation ID is in the path, so each callback URL is specific to one
// payment, as MTN recommends.
import { NextResponse } from "next/server";
import { getRailOperation, refreshRailOperation } from "@/lib/server/rails";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function handle(_req: Request, ctx: { params: Promise<{ provider: string; operationId: string }> }) {
    const { provider, operationId } = await ctx.params;
    if (!UUID.test(operationId)) return NextResponse.json({ ok: true });
    try {
        const op = await getRailOperation(operationId);
        if (op && op.provider === provider && op.status === "pending") {
            await refreshRailOperation(operationId);
        }
    } catch (e) {
        console.error("rail webhook failed:", e);
    }
    // Always 200, so the provider doesn't learn which operations exist.
    return NextResponse.json({ ok: true });
}

export const POST = handle;
export const PUT = handle;

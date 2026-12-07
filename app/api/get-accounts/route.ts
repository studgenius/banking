import { NextResponse } from "next/server";
import { getLoggedInUser } from "@/lib/actions/user.actions";
import { getAccounts } from "@/lib/actions/bank.actions";

// Returns the signed-in user's accounts. The user always comes from the
// session cookie; a userId in the URL is ignored.
export async function GET() {
    try {
        const user = await getLoggedInUser();
        if (!user) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const result = await getAccounts({ userId: user.$id });
        if (!result) {
            return NextResponse.json({ error: "Server Error" }, { status: 500 });
        }

        return NextResponse.json({
            data: result.data,
            totalBanks: result.totalBanks,
            totalCurrentBalance: result.totalCurrentBalance,
        });
    } catch (error) {
        console.error("API Error loading accounts:", error);
        return NextResponse.json({ error: "Server Error" }, { status: 500 });
    }
}

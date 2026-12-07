import { NextResponse } from "next/server";
import { createSessionClient } from "@/lib/supabase/server";
import { registerDevice } from "@/lib/server/devices";

// Supabase sends users here after they click the email confirmation link.
export async function GET(request: Request) {
    const { searchParams, origin } = new URL(request.url);
    const code = searchParams.get("code");

    if (code) {
        const supabase = await createSessionClient();
        const { data, error } = await supabase.auth.exchangeCodeForSession(code);
        if (!error) {
            if (data.user) {
                const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
                await registerDevice(data.user.id, request.headers.get("user-agent"), ip);
            }
            return NextResponse.redirect(`${origin}/`);
        }
    }

    return NextResponse.redirect(`${origin}/sign-in?error=confirmation`);
}

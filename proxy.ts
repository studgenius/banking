import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

// Refreshes the Supabase session on every request so Server Components always
// see a valid user, and sends signed-out visitors to the sign-in page.
export async function proxy(request: NextRequest) {
    let response = NextResponse.next({ request });

    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !key) return response;

    const supabase = createServerClient(url, key, {
        cookies: {
            getAll() {
                return request.cookies.getAll();
            },
            setAll(cookiesToSet) {
                cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
                response = NextResponse.next({ request });
                cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
            },
        },
    });

    const { data } = await supabase.auth.getUser();
    const path = request.nextUrl.pathname;
    const isPublic =
        path.startsWith("/sign-in") || path.startsWith("/sign-up") || path.startsWith("/auth/") || path.startsWith("/api/");

    if (!data.user && !isPublic) {
        const signIn = request.nextUrl.clone();
        signIn.pathname = "/sign-in";
        signIn.search = "";
        return NextResponse.redirect(signIn);
    }

    // Users with two-step sign-in must enter their code before seeing the app.
    if (data.user && !isPublic && !path.startsWith("/mfa")) {
        const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
        if (aal?.nextLevel === "aal2" && aal.currentLevel !== "aal2") {
            const mfa = request.nextUrl.clone();
            mfa.pathname = "/mfa";
            mfa.search = "";
            return NextResponse.redirect(mfa);
        }
    }

    return response;
}

export const config = {
    matcher: ["/((?!_next/static|_next/image|favicon.ico|icons/|fonts/|monitoring|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ttf)$).*)"],
};

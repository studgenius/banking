// Server-side Supabase clients. Never import this file from a client component.
import { createServerClient } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { supabasePublishableKey, supabaseSecretKey, supabaseUrl } from "./env";

/**
 * Acts as the signed-in user (row-level security applies). Reads and refreshes
 * the session cookies.
 */
export async function createSessionClient(): Promise<SupabaseClient> {
    const cookieStore = await cookies();
    return createServerClient(supabaseUrl(), supabasePublishableKey(), {
        cookies: {
            getAll() {
                return cookieStore.getAll();
            },
            setAll(cookiesToSet) {
                try {
                    cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
                } catch {
                    // Called from a Server Component, where cookies are read-only.
                    // The proxy refreshes the session instead.
                }
            },
        },
    });
}

let admin: SupabaseClient | null = null;

/**
 * Bypasses row-level security. Use only after checking the signed-in user,
 * and only on the server.
 */
export function createAdminClient(): SupabaseClient {
    if (!admin) {
        admin = createClient(supabaseUrl(), supabaseSecretKey(), {
            auth: { persistSession: false, autoRefreshToken: false },
        });
    }
    return admin;
}

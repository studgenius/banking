// Supabase settings. New projects use publishable/secret keys; the older
// anon/service_role names are accepted as fallbacks. Values are trimmed and an
// empty value counts as missing, because a stray space or newline pasted into
// Vercel is a common cause of "Invalid API key".
function read(...names: string[]): string | undefined {
    for (const name of names) {
        const value = process.env[name]?.trim();
        if (value) return value;
    }
    return undefined;
}

// Names the Vercel Supabase integration and older guides use are accepted too.
const PUBLISHABLE_KEY_NAMES = [
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    "NEXT_PUBLIC_SUPABASE_ANON_KEY",
    "SUPABASE_PUBLISHABLE_KEY",
    "SUPABASE_ANON_KEY",
];

export function supabaseUrl(): string {
    const url = read("NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL");
    if (!url) throw new Error("NEXT_PUBLIC_SUPABASE_URL is not set");
    return url.replace(/\/+$/, "");
}

export function supabasePublishableKey(): string {
    const key = read(...PUBLISHABLE_KEY_NAMES);
    if (!key) throw new Error("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (or NEXT_PUBLIC_SUPABASE_ANON_KEY) is not set");
    return key;
}

/** Server only. Never expose this key to the browser. */
export function supabaseSecretKey(): string {
    const key = read("SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY");
    if (!key) throw new Error("SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) is not set");
    return key;
}

/** True when the Supabase URL and publishable key are both set. */
export function hasSupabaseConfig(): boolean {
    return Boolean(read("NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL") && read(...PUBLISHABLE_KEY_NAMES));
}

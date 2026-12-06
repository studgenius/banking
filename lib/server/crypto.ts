// Server-only helpers for protecting secrets at rest.
// Never import this file from a client component.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const PREFIX = "enc:v1:";
let warnedMissingKey = false;

function getKey(): Buffer | null {
    const raw = process.env.TOKEN_ENCRYPTION_KEY;
    if (!raw) return null;
    const key = Buffer.from(raw, "base64");
    if (key.length !== 32) {
        throw new Error("TOKEN_ENCRYPTION_KEY must be 32 bytes, base64-encoded");
    }
    return key;
}

/**
 * Encrypts a secret (for example a provider access token) with AES-256-GCM.
 * In production a missing key is an error, so secrets are never stored in clear.
 * In development it falls back to plain text with a warning.
 */
export function encryptSecret(plain: string): string {
    const key = getKey();
    if (!key) {
        if (process.env.NODE_ENV === "production") {
            throw new Error("TOKEN_ENCRYPTION_KEY is not set");
        }
        if (!warnedMissingKey) {
            console.warn("TOKEN_ENCRYPTION_KEY is not set: storing secrets unencrypted (development only)");
            warnedMissingKey = true;
        }
        return plain;
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return PREFIX + Buffer.concat([iv, tag, data]).toString("base64url");
}

/**
 * Decrypts a value written by encryptSecret. Values without the prefix are
 * legacy plain-text records and are returned unchanged.
 */
export function decryptSecret(stored: string | undefined | null): string {
    if (!stored || !stored.startsWith(PREFIX)) return stored ?? "";
    const key = getKey();
    if (!key) throw new Error("TOKEN_ENCRYPTION_KEY is not set but an encrypted secret was found");
    const buf = Buffer.from(stored.slice(PREFIX.length), "base64url");
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const data = buf.subarray(28);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

/** A random, non-reversible public ID that a user can share to receive transfers. */
export function newShareId(): string {
    return randomBytes(16).toString("base64url");
}

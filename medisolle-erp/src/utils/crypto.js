/**
 * Local Encryption & Authentication Crypto Engine (CryptoJS AES-256 + Salted SHA-256)
 *
 * Security model:
 * - Each user account gets a unique random 128-bit salt + PBKDF2-SHA256 hash (10,000 iterations).
 * - Customer PII (phone, alternate phone, email, address, KYC attachments) is encrypted with
 *   AES-256 using a random 256-bit Data Encryption Key (DEK) so both Admin and Staff can decrypt
 *   records locally after login without sharing the Admin password.
 * - The DEK is stored wrapped in IndexedDB `settings` under `vault_config`:
 *     - Standard Mode (no custom passphrase): wrapped with a locally generated device wrap key.
 *     - Passphrase Mode (optional user-configured passphrase): wrapped via PBKDF2 from the
 *       user's passphrase; the unlocked DEK lives strictly in memory during the session.
 * - Note: Client-side encryption protects resting snapshots/backups and casual inspection; it
 *   does not defend against a compromised browser session or someone with full unlocked access.
 */

const ENC_PREFIX = 'ENC::';
const DEK_CHECK_PLAINTEXT = 'MEDISOLLE_VAULT_OK_v1';

function getCryptoJS() {
    if (!window.CryptoJS) {
        throw new Error('CryptoJS library failed to load. Ensure assets/vendor/crypto-js.js is present.');
    }
    return window.CryptoJS;
}

let activeDEK = null;

/** Generate cryptographically random hex string */
export function randomHex(bytes = 16) {
    const C = getCryptoJS();
    return C.lib.WordArray.random(bytes).toString(C.enc.Hex);
}

/** Deterministic SHA-256 hash for normalized lookup fields (e.g., phone_hash deduplication) */
export function sha256(value) {
    const C = getCryptoJS();
    return C.SHA256(String(value || '')).toString(C.enc.Hex);
}

/** Create per-user salted PBKDF2-SHA256 password hash record */
export function hashPassword(password, salt = null) {
    const C = getCryptoJS();
    const useSalt = salt || randomHex(16);
    const derived = C.PBKDF2(String(password), useSalt, {
        keySize: 256 / 32,
        iterations: 10000,
        hasher: C.algo.SHA256
    }).toString(C.enc.Hex);
    return { salt: useSalt, hash: derived, algo: 'PBKDF2-SHA256-10000' };
}

/** Verify password against stored hash (supports legacy salted SHA-256 fallback) */
export function verifyPassword(password, userRecord) {
    if (!userRecord || !password) return false;
    if (userRecord.password_salt && userRecord.password_algo === 'PBKDF2-SHA256-10000') {
        const check = hashPassword(password, userRecord.password_salt);
        return constantTimeEqual(check.hash, userRecord.password_hash);
    }
    // Legacy Medisolle phase 1 compatibility
    const C = getCryptoJS();
    const legacy = C.SHA256(String(password) + 'medisolle_salt').toString(C.enc.Hex);
    return constantTimeEqual(legacy, userRecord.password_hash);
}

function constantTimeEqual(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
        diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
}

/** Derive AES-256 key from passphrase + salt */
function deriveKey(passphrase, salt) {
    const C = getCryptoJS();
    return C.PBKDF2(String(passphrase), salt, {
        keySize: 256 / 32,
        iterations: 10000,
        hasher: C.algo.SHA256
    }).toString(C.enc.Hex);
}

/**
 * Create a brand-new vault configuration during first-time setup.
 * Returns vaultConfig object to persist in `settings` under key `'vault_config'`.
 */
export function createVaultConfig(customPassphrase = '') {
    const C = getCryptoJS();
    const dek = randomHex(32);
    const hasPassphrase = Boolean(customPassphrase && customPassphrase.trim().length > 0);
    const wrapSalt = randomHex(16);
    const localWrapKey = hasPassphrase ? null : randomHex(32);
    const wrappingKey = hasPassphrase
        ? deriveKey(customPassphrase.trim(), wrapSalt)
        : deriveKey(localWrapKey, wrapSalt);

    const wrappedDEK = C.AES.encrypt(dek, wrappingKey).toString();
    const verifier = C.AES.encrypt(DEK_CHECK_PLAINTEXT, dek).toString();

    activeDEK = dek;

    return {
        mode: hasPassphrase ? 'passphrase' : 'local',
        wrap_salt: wrapSalt,
        local_wrap_key: localWrapKey, // null when user-configured passphrase mode is active
        wrapped_dek: wrappedDEK,
        verifier,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
    };
}

/** Attempt to unlock vault automatically (works in local mode; returns false if passphrase required) */
export function tryAutoUnlockVault(vaultConfig) {
    if (!vaultConfig) return false;
    if (vaultConfig.mode === 'passphrase') {
        activeDEK = null;
        return false;
    }
    return unlockVaultWithPassphrase(vaultConfig, vaultConfig.local_wrap_key || '');
}

/** Unlock vault with user passphrase (or local wrap key) */
export function unlockVaultWithPassphrase(vaultConfig, secret) {
    if (!vaultConfig || !secret) return false;
    try {
        const C = getCryptoJS();
        const wrappingKey = deriveKey(String(secret).trim(), vaultConfig.wrap_salt);
        const bytes = C.AES.decrypt(vaultConfig.wrapped_dek, wrappingKey);
        const dek = bytes.toString(C.enc.Utf8);
        if (!dek || dek.length < 32) return false;

        const verifyBytes = C.AES.decrypt(vaultConfig.verifier, dek);
        if (verifyBytes.toString(C.enc.Utf8) !== DEK_CHECK_PLAINTEXT) return false;

        activeDEK = dek;
        return true;
    } catch {
        return false;
    }
}

/** Check whether DEK is currently unlocked in memory */
export function isVaultUnlocked() {
    return Boolean(activeDEK);
}

/** Lock vault (clears DEK from memory — called on logout if passphrase mode active) */
export function lockVault() {
    activeDEK = null;
}

/** Re-wrap the existing DEK with a new passphrase (or clear back to local mode) without losing data */
export function rewrapVaultConfig(currentVaultConfig, newPassphrase = '') {
    if (!activeDEK) {
        throw new Error('Vault must be unlocked before changing passphrase.');
    }
    const C = getCryptoJS();
    const hasPassphrase = Boolean(newPassphrase && newPassphrase.trim().length > 0);
    const wrapSalt = randomHex(16);
    const localWrapKey = hasPassphrase ? null : randomHex(32);
    const wrappingKey = hasPassphrase
        ? deriveKey(newPassphrase.trim(), wrapSalt)
        : deriveKey(localWrapKey, wrapSalt);

    return {
        ...currentVaultConfig,
        mode: hasPassphrase ? 'passphrase' : 'local',
        wrap_salt: wrapSalt,
        local_wrap_key: localWrapKey,
        wrapped_dek: C.AES.encrypt(activeDEK, wrappingKey).toString(),
        verifier: C.AES.encrypt(DEK_CHECK_PLAINTEXT, activeDEK).toString(),
        updated_at: new Date().toISOString()
    };
}

/** AES-256 encrypt a string value using the unlocked DEK */
export function encryptField(plainText) {
    if (plainText === null || plainText === undefined || plainText === '') return '';
    const str = String(plainText);
    if (str.startsWith(ENC_PREFIX)) return str; // prevent double-encryption
    if (!activeDEK) {
        throw new Error('Encryption vault is locked. Please unlock the vault first.');
    }
    const C = getCryptoJS();
    return ENC_PREFIX + C.AES.encrypt(str, activeDEK).toString();
}

/** AES-256 decrypt a string value using the unlocked DEK (returns plaintext gracefully if unencrypted) */
export function decryptField(cipherText) {
    if (cipherText === null || cipherText === undefined || cipherText === '') return '';
    const str = String(cipherText);
    if (!str.startsWith(ENC_PREFIX)) return str;
    if (!activeDEK) return '[Vault Locked]';
    try {
        const C = getCryptoJS();
        const raw = str.slice(ENC_PREFIX.length);
        const bytes = C.AES.decrypt(raw, activeDEK);
        const out = bytes.toString(C.enc.Utf8);
        return out || '';
    } catch {
        return '[Decryption Error]';
    }
}

/** Encrypt a binary/dataURL KYC payload */
export function encryptPayload(dataUrl) {
    return encryptField(dataUrl);
}

/** Decrypt a binary/dataURL KYC payload */
export function decryptPayload(cipherText) {
    return decryptField(cipherText);
}

/** Helper to check if a field is already AES-encrypted */
export function isEncryptedValue(val) {
    return typeof val === 'string' && val.startsWith(ENC_PREFIX);
}

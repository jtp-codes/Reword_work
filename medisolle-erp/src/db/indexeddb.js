/**
 * Local-First Encrypted IndexedDB Engine (8 Object Stores + Schema Migrations)
 * Stores: users, categories, equipment, customers, rentals, maintenance_logs, audit_logs, settings
 * Zero cloud communication — 100% browser-local persistence.
 */

import { APP_META, DEFAULT_SHOP_SETTINGS } from '../utils/config.js';
import { decryptField, decryptPayload, encryptField, encryptPayload, isVaultUnlocked, sha256 } from '../utils/crypto.js';
import { normalizeIndianPhone } from '../utils/formatters.js';

export const STORE_NAMES = [
    'users',
    'categories',
    'equipment',
    'customers',
    'rentals',
    'maintenance_logs',
    'audit_logs',
    'settings'
];

let dbInstance = null;
let onCriticalWriteHook = null;

/** Register callback fired after critical mutations (used by auto-backup engine) */
export function setCriticalWriteHook(fn) {
    onCriticalWriteHook = typeof fn === 'function' ? fn : null;
}

/** Notify backup hook after critical mutations */
export function notifyCriticalWrite(reason) {
    if (onCriticalWriteHook) {
        try { onCriticalWriteHook(reason); } catch (err) { console.warn('Backup hook error:', err); }
    }
}

/** Open and migrate IndexedDB schema */
export function initDatabase() {
    if (dbInstance) return Promise.resolve(dbInstance);

    return new Promise((resolve, reject) => {
        const request = indexedDB.open(APP_META.dbName, APP_META.dbVersion);

        request.onerror = () => reject(request.error || new Error('Failed to open IndexedDB.'));

        request.onupgradeneeded = (event) => {
            const db = event.target.result;

            if (!db.objectStoreNames.contains('users')) {
                const s = db.createObjectStore('users', { keyPath: 'id', autoIncrement: true });
                s.createIndex('username', 'username', { unique: true });
                s.createIndex('user_id', 'user_id', { unique: true });
                s.createIndex('role', 'role', { unique: false });
            }

            if (!db.objectStoreNames.contains('categories')) {
                const s = db.createObjectStore('categories', { keyPath: 'id', autoIncrement: true });
                s.createIndex('category_name', 'category_name', { unique: true });
            }

            if (!db.objectStoreNames.contains('equipment')) {
                const s = db.createObjectStore('equipment', { keyPath: 'id', autoIncrement: true });
                s.createIndex('equipment_id', 'equipment_id', { unique: true });
                s.createIndex('serial_number', 'serial_number', { unique: true });
                s.createIndex('category', 'category', { unique: false });
                s.createIndex('status', 'status', { unique: false });
            }

            if (!db.objectStoreNames.contains('customers')) {
                const s = db.createObjectStore('customers', { keyPath: 'id', autoIncrement: true });
                s.createIndex('customer_id', 'customer_id', { unique: true });
                s.createIndex('status', 'status', { unique: false });
                s.createIndex('phone_hash', 'phone_hash', { unique: false });
            }

            if (!db.objectStoreNames.contains('rentals')) {
                const s = db.createObjectStore('rentals', { keyPath: 'id', autoIncrement: true });
                s.createIndex('rental_id', 'rental_id', { unique: true });
                s.createIndex('customer_id', 'customer_id', { unique: false });
                s.createIndex('status', 'status', { unique: false });
                s.createIndex('end_date', 'end_date', { unique: false });
            }

            if (!db.objectStoreNames.contains('maintenance_logs')) {
                const s = db.createObjectStore('maintenance_logs', { keyPath: 'id', autoIncrement: true });
                s.createIndex('log_id', 'log_id', { unique: true });
                s.createIndex('equipment_id', 'equipment_id', { unique: false });
                s.createIndex('status', 'status', { unique: false });
                s.createIndex('created_at', 'created_at', { unique: false });
            }

            if (!db.objectStoreNames.contains('audit_logs')) {
                const s = db.createObjectStore('audit_logs', { keyPath: 'id', autoIncrement: true });
                s.createIndex('timestamp', 'timestamp', { unique: false });
                s.createIndex('username', 'username', { unique: false });
                s.createIndex('action', 'action', { unique: false });
                s.createIndex('entity_type', 'entity_type', { unique: false });
            }

            if (!db.objectStoreNames.contains('settings')) {
                db.createObjectStore('settings', { keyPath: 'key' });
            }
        };

        request.onsuccess = () => {
            dbInstance = request.result;
            dbInstance.onversionchange = () => {
                dbInstance.close();
                dbInstance = null;
            };
            resolve(dbInstance);
        };
    });
}

function getDB() {
    if (!dbInstance) throw new Error('Database not initialized.');
    return dbInstance;
}

export function getAll(storeName) {
    return new Promise((resolve, reject) => {
        const tx = getDB().transaction([storeName], 'readonly');
        const req = tx.objectStore(storeName).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
    });
}

export function getByKey(storeName, key) {
    return new Promise((resolve, reject) => {
        const tx = getDB().transaction([storeName], 'readonly');
        const req = tx.objectStore(storeName).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
    });
}

export function getByIndex(storeName, indexName, value) {
    return new Promise((resolve, reject) => {
        const tx = getDB().transaction([storeName], 'readonly');
        const req = tx.objectStore(storeName).index(indexName).get(value);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
    });
}

export function getAllByIndex(storeName, indexName, value) {
    return new Promise((resolve, reject) => {
        const tx = getDB().transaction([storeName], 'readonly');
        const req = tx.objectStore(storeName).index(indexName).getAll(value);
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
    });
}

export function addRecord(storeName, record) {
    return new Promise((resolve, reject) => {
        const tx = getDB().transaction([storeName], 'readwrite');
        const req = tx.objectStore(storeName).add(record);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

export function putRecord(storeName, record) {
    return new Promise((resolve, reject) => {
        const tx = getDB().transaction([storeName], 'readwrite');
        const req = tx.objectStore(storeName).put(record);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

export function deleteRecord(storeName, key) {
    return new Promise((resolve, reject) => {
        const tx = getDB().transaction([storeName], 'readwrite');
        const req = tx.objectStore(storeName).delete(key);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
    });
}

export function clearStore(storeName) {
    return new Promise((resolve, reject) => {
        const tx = getDB().transaction([storeName], 'readwrite');
        const req = tx.objectStore(storeName).clear();
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
    });
}

/* ============================================================================
 * Settings helpers (key-value store in IndexedDB)
 * ========================================================================== */

export async function getSetting(key, fallback = null) {
    const rec = await getByKey('settings', key);
    return rec ? rec.value : fallback;
}

export async function setSetting(key, value) {
    return putRecord('settings', { key, value, updated_at: new Date().toISOString() });
}

export async function getShopSettings() {
    const saved = await getSetting('shop_profile', null);
    return { ...DEFAULT_SHOP_SETTINGS, ...(saved || {}) };
}

export async function saveShopSettings(partial) {
    const current = await getShopSettings();
    const merged = { ...current, ...partial };
    await setSetting('shop_profile', merged);
    notifyCriticalWrite('settings_updated');
    return merged;
}

/** Generate sequential document numbers (INV-2026-0001, QT-2026-0001, DC-2026-0001) */
export async function nextDocumentNumber(type = 'INVOICE', prefix = 'INV') {
    const year = new Date().getFullYear();
    const key = `seq_${type.toLowerCase()}_${year}`;
    const current = Number(await getSetting(key, 0)) || 0;
    const next = current + 1;
    await setSetting(key, next);
    return `${prefix}-${year}-${String(next).padStart(4, '0')}`;
}

/* ============================================================================
 * Customer PII encryption/decryption helpers (AES-256)
 * ========================================================================== */

export function encryptCustomerRecord(plainCustomer) {
    const normalizedPhone = normalizeIndianPhone(plainCustomer.phone);
    const encryptedAttachments = (plainCustomer.kyc_attachments || []).map(att => ({
        ...att,
        data: isEncryptedSafe(att.data) ? att.data : encryptPayload(att.data)
    }));

    return {
        ...plainCustomer,
        phone: encryptField(normalizedPhone),
        phone_hash: normalizedPhone ? sha256(normalizedPhone) : '',
        alt_phone: plainCustomer.alt_phone ? encryptField(normalizeIndianPhone(plainCustomer.alt_phone)) : '',
        email: encryptField(plainCustomer.email || ''),
        address: encryptField(plainCustomer.address || ''),
        kyc_attachments: encryptedAttachments
    };
}

function isEncryptedSafe(val) {
    return typeof val === 'string' && val.startsWith('ENC::');
}

export function decryptCustomerRecord(storedCustomer, includeAttachments = false) {
    if (!storedCustomer) return null;
    if (!isVaultUnlocked()) {
        return {
            ...storedCustomer,
            phone: '[Locked]',
            alt_phone: '[Locked]',
            email: '[Locked]',
            address: '[Locked]',
            kyc_attachments: (storedCustomer.kyc_attachments || []).map(a => ({ ...a, data: '' }))
        };
    }
    return {
        ...storedCustomer,
        phone: decryptField(storedCustomer.phone),
        alt_phone: decryptField(storedCustomer.alt_phone),
        email: decryptField(storedCustomer.email),
        address: decryptField(storedCustomer.address),
        kyc_attachments: (storedCustomer.kyc_attachments || []).map(att => ({
            ...att,
            data: includeAttachments ? decryptPayload(att.data) : att.data
        }))
    };
}

export async function getAllCustomersDecrypted(includeAttachments = false) {
    const rows = await getAll('customers');
    return rows.map(r => decryptCustomerRecord(r, includeAttachments));
}

export async function getCustomerDecryptedByCustomerId(customerId, includeAttachments = false) {
    const row = await getByIndex('customers', 'customer_id', customerId);
    return decryptCustomerRecord(row, includeAttachments);
}

/* ============================================================================
 * Immutable Audit Logger
 * ========================================================================== */

export async function logAudit({ user = null, action, entityType = 'system', entityId = '', details = '', status = 'Success' }) {
    try {
        await addRecord('audit_logs', {
            timestamp: new Date().toISOString(),
            user_id: user?.user_id || 'SYSTEM',
            username: user?.username || 'system',
            user_role: user?.role || 'system',
            action,
            entity_type: entityType,
            entity_id: entityId,
            status,
            details: typeof details === 'string' ? details : JSON.stringify(details)
        });
    } catch (err) {
        console.warn('Audit log write failed:', err);
    }
}

/* ============================================================================
 * Snapshot Export / Atomic Restore / Complete Wipe
 * ========================================================================== */

export async function exportDatabaseSnapshot({ includeKYC = true, reason = 'manual' } = {}) {
    const [users, categories, equipment, customers, rentals, maintenance_logs, audit_logs, settingsRaw] = await Promise.all([
        getAll('users'),
        getAll('categories'),
        getAll('equipment'),
        getAll('customers'),
        getAll('rentals'),
        getAll('maintenance_logs'),
        getAll('audit_logs'),
        getAll('settings')
    ]);

    // Never serialize browser FileSystemDirectoryHandle objects into JSON
    const settings = settingsRaw.filter(s => s.key !== 'backup_folder_handle');

    const safeCustomers = includeKYC
        ? customers
        : customers.map(c => ({ ...c, kyc_attachments: [] }));

    return {
        format: APP_META.backupFormat,
        version: APP_META.backupVersion,
        app_version: APP_META.version,
        reason,
        exported_at: new Date().toISOString(),
        includes_kyc: includeKYC,
        counts: {
            users: users.length,
            categories: categories.length,
            equipment: equipment.length,
            customers: safeCustomers.length,
            rentals: rentals.length,
            maintenance_logs: maintenance_logs.length,
            audit_logs: audit_logs.length,
            settings: settings.length
        },
        stores: {
            users,
            categories,
            equipment,
            customers: safeCustomers,
            rentals,
            maintenance_logs,
            audit_logs,
            settings
        }
    };
}

/** Validate backup JSON schema strictly before wiping anything */
export function validateBackupSnapshot(parsed) {
    const errors = [];
    if (!parsed || typeof parsed !== 'object') {
        return { valid: false, errors: ['File is not a valid JSON object.'] };
    }

    // Support both new MedisolleERP_Backup format and legacy flat backup format
    const stores = parsed.stores && typeof parsed.stores === 'object' ? parsed.stores : parsed;
    const requiredArrays = ['users', 'equipment', 'customers', 'rentals'];

    for (const key of requiredArrays) {
        if (!Array.isArray(stores[key])) {
            errors.push(`Missing or invalid "${key}" array.`);
        }
    }
    const optionalArrays = ['categories', 'maintenance_logs', 'audit_logs', 'settings'];
    for (const key of optionalArrays) {
        if (stores[key] !== undefined && !Array.isArray(stores[key])) {
            errors.push(`Field "${key}" must be an array.`);
        }
    }

    if (stores.users && stores.users.length === 0) {
        errors.push('Backup contains zero users; restore blocked to prevent lockout.');
    }

    return {
        valid: errors.length === 0,
        errors,
        isLegacy: !parsed.stores,
        normalizedStores: {
            users: stores.users || [],
            categories: stores.categories || [],
            equipment: stores.equipment || [],
            customers: stores.customers || [],
            rentals: stores.rentals || [],
            maintenance_logs: stores.maintenance_logs || [],
            audit_logs: stores.audit_logs || [],
            settings: stores.settings || []
        },
        exportedAt: parsed.exported_at || parsed.timestamp || null,
        counts: {
            users: (stores.users || []).length,
            categories: (stores.categories || []).length,
            equipment: (stores.equipment || []).length,
            customers: (stores.customers || []).length,
            rentals: (stores.rentals || []).length,
            maintenance_logs: (stores.maintenance_logs || []).length,
            audit_logs: (stores.audit_logs || []).length,
            settings: (stores.settings || []).length
        }
    };
}

/** Restore validated snapshot atomically into IndexedDB (preserves local backup folder handle) */
export async function restoreDatabaseSnapshot(normalizedStores) {
    const existingHandle = await getSetting('backup_folder_handle', null);

    return new Promise((resolve, reject) => {
        const tx = getDB().transaction(STORE_NAMES, 'readwrite');
        tx.onerror = () => reject(tx.error || new Error('Restore transaction failed.'));
        tx.onabort = () => reject(tx.error || new Error('Restore transaction aborted.'));
        tx.oncomplete = () => resolve(true);

        for (const name of STORE_NAMES) {
            const store = tx.objectStore(name);
            store.clear();
            const rows = normalizedStores[name] || [];
            for (const row of rows) {
                store.put(row);
            }
        }

        if (existingHandle) {
            tx.objectStore('settings').put({
                key: 'backup_folder_handle',
                value: existingHandle,
                updated_at: new Date().toISOString()
            });
        }
    });
}

/** Completely wipe all 8 stores (returns app to fresh first-time Admin Setup state) */
export async function wipeAllData() {
    return new Promise((resolve, reject) => {
        const tx = getDB().transaction(STORE_NAMES, 'readwrite');
        tx.onerror = () => reject(tx.error);
        tx.oncomplete = () => resolve(true);
        for (const name of STORE_NAMES) {
            tx.objectStore(name).clear();
        }
    });
}

/**
 * Automated Local Folder Backup & Restore Engine (File System Access API + Download Fallback)
 * - Links a user-chosen local folder (e.g., D:\Medisolle_Backups or USB drive) once.
 * - Persists the FileSystemDirectoryHandle directly in IndexedDB.
 * - Writes timestamped JSON snapshots on Startup, Critical Writes (toggleable), Logout, and Backup & Exit.
 * - Falls back seamlessly to standard file download when File System Access API isn't supported
 *   or permission has expired.
 */

import { fileTimestamp } from '../utils/formatters.js';
import { triggerDownload } from '../utils/ui.js';
import {
    exportDatabaseSnapshot,
    getSetting,
    getShopSettings,
    logAudit,
    restoreDatabaseSnapshot,
    setSetting,
    validateBackupSnapshot
} from './indexeddb.js';

let cachedHandle = null;
let hasUnsavedChanges = false;
let lastBackupMeta = null;
let statusListener = null;

export function supportsFileSystemAccess() {
    return typeof window.showDirectoryPicker === 'function';
}

export function onBackupStatusChange(fn) {
    statusListener = typeof fn === 'function' ? fn : null;
}

function emitStatus() {
    if (statusListener) statusListener(getBackupState());
}

export async function initBackupEngine() {
    try {
        cachedHandle = await getSetting('backup_folder_handle', null);
        lastBackupMeta = await getSetting('last_backup_meta', null);
    } catch {
        cachedHandle = null;
    }
    emitStatus();
}

export function getBackupState() {
    return {
        supported: supportsFileSystemAccess(),
        linked: Boolean(cachedHandle),
        folderName: cachedHandle?.name || null,
        hasUnsavedChanges,
        lastBackupAt: lastBackupMeta?.timestamp || null,
        lastBackupMode: lastBackupMeta?.mode || null,
        lastBackupFile: lastBackupMeta?.filename || null
    };
}

/** Check permission without prompting user */
export async function checkFolderPermission(handle = cachedHandle) {
    if (!handle) return 'none';
    try {
        return await handle.queryPermission({ mode: 'readwrite' });
    } catch {
        return 'denied';
    }
}

/** Prompt user to pick a local backup folder and persist handle in IndexedDB */
export async function linkBackupFolder(user = null) {
    if (!supportsFileSystemAccess()) {
        throw new Error('Your browser does not support direct folder access. Use Chrome or Edge on Desktop — automatic JSON downloads remain available as fallback.');
    }
    const handle = await window.showDirectoryPicker({
        id: 'medisolle-backups',
        mode: 'readwrite',
        startIn: 'documents'
    });
    cachedHandle = handle;
    await setSetting('backup_folder_handle', handle);
    await logAudit({
        user,
        action: 'Link Backup Folder',
        entityType: 'backup',
        details: `Linked local backup folder: ${handle.name}`
    });
    emitStatus();
    return handle;
}

/** Re-request write permission on an already-linked folder */
export async function requestFolderPermission() {
    if (!cachedHandle) return false;
    try {
        const res = await cachedHandle.requestPermission({ mode: 'readwrite' });
        emitStatus();
        return res === 'granted';
    } catch {
        return false;
    }
}

/** Unlink saved local backup folder */
export async function unlinkBackupFolder(user = null) {
    cachedHandle = null;
    await setSetting('backup_folder_handle', null);
    await logAudit({
        user,
        action: 'Unlink Backup Folder',
        entityType: 'backup',
        details: 'Removed local backup folder link'
    });
    emitStatus();
}

export function markDirty() {
    hasUnsavedChanges = true;
    emitStatus();
}

/**
 * Perform a backup snapshot.
 * @param {Object} opts
 * @param {string} opts.reason - 'startup' | 'critical_write' | 'manual' | 'logout' | 'exit'
 * @param {boolean} [opts.allowDownloadFallback=true] - trigger browser file download if FS API unavailable
 * @param {boolean} [opts.silent=false] - if true, only write to FS handle if permission is already granted
 * @param {Object} [opts.user=null]
 */
export async function performBackup({
    reason = 'manual',
    allowDownloadFallback = true,
    silent = false,
    user = null
} = {}) {
    const shop = await getShopSettings();
    const includeKYC = shop.include_kyc_in_backup !== false;
    const snapshot = await exportDatabaseSnapshot({ includeKYC, reason });
    const json = JSON.stringify(snapshot, null, 2);
    const filename = `medisolle_backup_${fileTimestamp()}_${reason}.json`;

    // Attempt direct silent write to linked local folder
    if (cachedHandle) {
        try {
            let perm = await checkFolderPermission(cachedHandle);
            if (perm !== 'granted' && !silent) {
                perm = await cachedHandle.requestPermission({ mode: 'readwrite' });
            }
            if (perm === 'granted') {
                const fileHandle = await cachedHandle.getFileHandle(filename, { create: true });
                const writable = await fileHandle.createWritable();
                await writable.write(json);
                await writable.close();

                hasUnsavedChanges = false;
                lastBackupMeta = { timestamp: new Date().toISOString(), mode: 'folder', filename, reason };
                await setSetting('last_backup_meta', lastBackupMeta);
                emitStatus();
                return { ok: true, mode: 'folder', filename, folderName: cachedHandle.name };
            }
        } catch (err) {
            console.warn('Direct folder backup failed, falling back:', err);
        }
    }

    // Fallback to standard browser file download
    if (allowDownloadFallback) {
        const blob = new Blob([json], { type: 'application/json' });
        triggerDownload(blob, filename);
        hasUnsavedChanges = false;
        lastBackupMeta = { timestamp: new Date().toISOString(), mode: 'download', filename, reason };
        await setSetting('last_backup_meta', lastBackupMeta);
        emitStatus();
        return { ok: true, mode: 'download', filename };
    }

    return { ok: false, mode: 'skipped', reason: 'no_permission' };
}

/** Auto-backup hook invoked after critical writes (if enabled in Settings) */
export async function handleCriticalWriteBackup(reason) {
    markDirty();
    try {
        const shop = await getShopSettings();
        if (!shop.auto_backup_on_write) return;
        if (!cachedHandle) return;
        const perm = await checkFolderPermission(cachedHandle);
        if (perm === 'granted') {
            await performBackup({ reason: 'auto_' + reason, allowDownloadFallback: false, silent: true });
        }
    } catch (err) {
        console.warn('Auto critical-write backup error:', err);
    }
}

/** Parse and validate an uploaded backup JSON File */
export async function parseAndValidateBackupFile(file) {
    const text = await file.text();
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch {
        return { valid: false, errors: ['Selected file is not valid JSON.'] };
    }
    return validateBackupSnapshot(parsed);
}

/** Execute validated JSON restore */
export async function executeRestore(validationResult, user = null) {
    if (!validationResult || !validationResult.valid) {
        throw new Error('Cannot restore an invalid backup snapshot.');
    }
    await restoreDatabaseSnapshot(validationResult.normalizedStores);
    hasUnsavedChanges = false;
    await logAudit({
        user,
        action: 'Database Restore',
        entityType: 'backup',
        details: `Restored backup (${validationResult.counts.equipment} equipment, ${validationResult.counts.customers} customers, ${validationResult.counts.rentals} rentals)`
    });
    emitStatus();
    return true;
}

/** Attach beforeunload safety net */
export function attachExitGuard() {
    window.addEventListener('beforeunload', (e) => {
        if (hasUnsavedChanges) {
            // Best-effort silent folder write if permission already granted
            if (cachedHandle) {
                performBackup({ reason: 'exit', allowDownloadFallback: false, silent: true }).catch(() => {});
            }
            e.preventDefault();
            e.returnValue = 'You have changes that have not been backed up to a local file yet.';
            return e.returnValue;
        }
    });
}

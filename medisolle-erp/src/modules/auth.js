/**
 * Authentication, Strict RBAC Matrix, First-Time Admin Setup Wizard & Staff Management
 * Roles:
 *  - 'admin': Full access (costs, profit/ROI, base prices, deletes, GSTR-1, audit log, users, wipe/restore)
 *  - 'staff': Counter operations only (rental desk, live availability with costs hidden, customer intake
 *             & KYC upload, QR scan/dispatch, return check-in, sanitization checklists, WhatsApp reminders)
 */

import {
    addRecord,
    getAll,
    getByIndex,
    getSetting,
    logAudit,
    notifyCriticalWrite,
    putRecord,
    saveShopSettings,
    setSetting
} from '../db/indexeddb.js';
import { DEFAULT_CATEGORIES, DEFAULT_SHOP_SETTINGS, INDIAN_STATES } from '../utils/config.js';
import {
    createVaultConfig,
    hashPassword,
    isVaultUnlocked,
    tryAutoUnlockVault,
    unlockVaultWithPassphrase,
    verifyPassword
} from '../utils/crypto.js';
import { esc, generateUserId, initials, isValidGSTIN } from '../utils/formatters.js';
import { icon } from '../utils/icons.js';
import { confirmDialog, openModal, toast } from '../utils/ui.js';

/** Strict RBAC permission matrix */
const PERMISSIONS = {
    admin: new Set([
        'dashboard:view',
        'dashboard:financials',
        'equipment:view',
        'equipment:create',
        'equipment:edit',
        'equipment:delete',
        'equipment:view_cost',
        'categories:manage',
        'customers:view',
        'customers:create',
        'customers:edit',
        'customers:delete',
        'customers:kyc_upload',
        'customers:kyc_delete',
        'rentals:view',
        'rentals:create',
        'rentals:override_rate',
        'rentals:return',
        'rentals:delete',
        'rentals:pdf',
        'alerts:view',
        'maintenance:view',
        'maintenance:sanitize',
        'maintenance:log_cost',
        'reports:view',
        'reports:gstr1',
        'reports:audit',
        'settings:view',
        'settings:edit',
        'users:manage',
        'backup:manage',
        'import:excel',
        'db:wipe'
    ]),
    staff: new Set([
        'dashboard:view',
        'equipment:view',
        'customers:view',
        'customers:create',
        'customers:edit',
        'customers:kyc_upload',
        'rentals:view',
        'rentals:create',
        'rentals:return',
        'rentals:pdf',
        'alerts:view',
        'maintenance:view',
        'maintenance:sanitize'
    ])
};

export function hasPermission(user, permission) {
    if (!user) return false;
    const role = user.role === 'admin' ? 'admin' : 'staff';
    return PERMISSIONS[role].has(permission);
}

export function isAdmin(user) {
    return user?.role === 'admin';
}

export function roleLabel(role) {
    return role === 'admin' ? 'Administrator' : 'Counter Staff';
}

export async function hasAnyUsers() {
    const users = await getAll('users');
    return users.length > 0;
}

/** Check vault status and auto-unlock if standard local mode */
export async function ensureVaultState() {
    const vault = await getSetting('vault_config', null);
    if (!vault) return { exists: false, unlocked: false, mode: 'none' };
    if (isVaultUnlocked()) return { exists: true, unlocked: true, mode: vault.mode };
    const unlocked = tryAutoUnlockVault(vault);
    return { exists: true, unlocked, mode: vault.mode };
}

/**
 * Render First-Time Admin Setup Wizard (zero fake data ever created!)
 */
export function renderSetupWizard(container, { onComplete }) {
    const stateOpts = INDIAN_STATES.map(s =>
        `<option value="${esc(s.name)}" data-code="${s.code}" ${s.code === '27' ? 'selected' : ''}>${esc(s.name)} (${s.code})</option>`
    ).join('');

    container.innerHTML = `
        <div class="auth-screen">
            <div class="auth-card auth-card-wide">
                <div class="auth-brand">
                    <img src="./assets/img/logo.svg" alt="Medisolle" class="auth-logo" />
                    <span class="auth-pill">${icon('shield', 14)} 100% Local-First · Zero Cloud Storage</span>
                </div>

                <div class="auth-heading">
                    <h2>First-Time Store Setup</h2>
                    <p>Create your primary Administrator account to initialize your encrypted browser database. No fake customers or rentals are pre-loaded.</p>
                </div>

                <form id="setupForm" novalidate>
                    <div class="form-section-title">${icon('key', 15)} Administrator Account</div>
                    <div class="form-grid-2">
                        <div class="form-group">
                            <label class="form-label" for="setupFullName">Full Name *</label>
                            <input type="text" id="setupFullName" class="form-control" placeholder="e.g. Anil Joseph" required autocomplete="name" />
                        </div>
                        <div class="form-group">
                            <label class="form-label" for="setupUsername">Username *</label>
                            <input type="text" id="setupUsername" class="form-control" placeholder="e.g. admin" required autocomplete="username" />
                        </div>
                    </div>
                    <div class="form-grid-2">
                        <div class="form-group">
                            <label class="form-label" for="setupPassword">Password * (min 6 chars)</label>
                            <input type="password" id="setupPassword" class="form-control" minlength="6" required autocomplete="new-password" />
                        </div>
                        <div class="form-group">
                            <label class="form-label" for="setupConfirmPassword">Confirm Password *</label>
                            <input type="password" id="setupConfirmPassword" class="form-control" minlength="6" required autocomplete="new-password" />
                        </div>
                    </div>

                    <div class="form-section-title">${icon('settings', 15)} Shop &amp; Billing Profile <span class="muted">(optional — editable later)</span></div>
                    <div class="form-grid-2">
                        <div class="form-group">
                            <label class="form-label" for="setupState">Shop State (for GST)</label>
                            <select id="setupState" class="form-control">${stateOpts}</select>
                        </div>
                        <div class="form-group">
                            <label class="form-label" for="setupGstin">Shop GSTIN</label>
                            <input type="text" id="setupGstin" class="form-control uppercase" placeholder="27ABCDE1234F1Z5" maxlength="15" />
                        </div>
                    </div>
                    <div class="form-grid-2">
                        <div class="form-group">
                            <label class="form-label" for="setupUpi">UPI ID (for Invoice QR)</label>
                            <input type="text" id="setupUpi" class="form-control" placeholder="e.g. medisolle@okaxis" />
                        </div>
                        <div class="form-group">
                            <label class="form-label" for="setupPassphrase">Vault Passphrase <span class="muted">(optional AES-256)</span></label>
                            <input type="password" id="setupPassphrase" class="form-control" placeholder="Leave blank for seamless shop PC login" autocomplete="new-password" />
                        </div>
                    </div>

                    <label class="checkbox-row mt-2">
                        <input type="checkbox" id="setupSeedCats" checked />
                        <span>Pre-load standard Medisolle equipment categories (Oxygen Concentrator, BiPAP/CPAP, ICU Beds, Ventilator, etc.) — <em>taxonomy only, zero fake inventory</em></span>
                    </label>

                    <div id="setupError" class="inline-alert inline-alert-danger hidden"></div>

                    <button type="submit" class="btn btn-primary btn-lg w-full mt-4" id="setupSubmitBtn">
                        ${icon('checkCircle', 18)} Initialize Medisolle ERP
                    </button>
                </form>

                <div class="auth-divider"><span>Already have a backup file?</span></div>
                <div class="text-center">
                    <label class="btn btn-outline btn-sm file-btn">
                        ${icon('upload', 15)} Restore from JSON Backup
                        <input type="file" id="setupRestoreInput" accept=".json,application/json" hidden />
                    </label>
                </div>

                <div class="auth-footer">
                    ${esc(DEFAULT_SHOP_SETTINGS.business_name)} · ${esc(DEFAULT_SHOP_SETTINGS.address_line2)}, ${esc(DEFAULT_SHOP_SETTINGS.pincode)} · ${esc(DEFAULT_SHOP_SETTINGS.phone_primary)}
                </div>
            </div>
        </div>
    `;

    const errBox = container.querySelector('#setupError');
    const showErr = (msg) => {
        errBox.textContent = msg;
        errBox.classList.remove('hidden');
    };

    container.querySelector('#setupForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        errBox.classList.add('hidden');

        const fullName = container.querySelector('#setupFullName').value.trim();
        const username = container.querySelector('#setupUsername').value.trim().toLowerCase();
        const password = container.querySelector('#setupPassword').value;
        const confirmPw = container.querySelector('#setupConfirmPassword').value;
        const stateSel = container.querySelector('#setupState');
        const stateName = stateSel.value;
        const stateCode = stateSel.selectedOptions[0]?.dataset.code || '27';
        const gstin = container.querySelector('#setupGstin').value.trim().toUpperCase();
        const upiId = container.querySelector('#setupUpi').value.trim();
        const vaultPassphrase = container.querySelector('#setupPassphrase').value;
        const seedCats = container.querySelector('#setupSeedCats').checked;

        if (!fullName) return showErr('Please enter your full name.');
        if (!username || !/^[a-z0-9._-]{3,32}$/.test(username)) {
            return showErr('Username must be 3–32 characters (letters, numbers, dot, dash, underscore).');
        }
        if (password.length < 6) return showErr('Password must be at least 6 characters long.');
        if (password !== confirmPw) return showErr('Passwords do not match.');
        if (!isValidGSTIN(gstin)) return showErr('Invalid GSTIN format (must be 15 characters, e.g., 27ABCDE1234F1Z5).');
        if (vaultPassphrase && vaultPassphrase.trim().length < 6) {
            return showErr('Custom vault passphrase must be at least 6 characters (or leave blank).');
        }

        const btn = container.querySelector('#setupSubmitBtn');
        btn.disabled = true;
        btn.textContent = 'Initializing encrypted database...';

        try {
            // 1. Create encryption vault (DEK)
            const vaultConfig = createVaultConfig(vaultPassphrase);
            await setSetting('vault_config', vaultConfig);

            // 2. Save shop settings
            await saveShopSettings({
                state: stateName,
                state_code: stateCode,
                gstin,
                upi_id: upiId
            });

            // 3. Create initial admin user (salted PBKDF2-SHA256)
            const { salt, hash, algo } = hashPassword(password);
            const now = new Date().toISOString();
            const adminUser = {
                user_id: generateUserId(new Set()),
                username,
                full_name: fullName,
                role: 'admin',
                status: 'Active',
                password_salt: salt,
                password_hash: hash,
                password_algo: algo,
                created_at: now,
                updated_at: now,
                last_login: now
            };
            adminUser.id = await addRecord('users', adminUser);

            // 4. Optional reference categories (no fake equipment/customers/rentals)
            if (seedCats) {
                for (const c of DEFAULT_CATEGORIES) {
                    await addRecord('categories', { ...c, created_at: now });
                }
            }

            await logAudit({
                user: adminUser,
                action: 'System Initialized',
                entityType: 'system',
                details: `Created primary admin "${username}". Categories seeded: ${seedCats ? DEFAULT_CATEGORIES.length : 0}. Vault mode: ${vaultConfig.mode}.`
            });

            toast('Medisolle ERP initialized successfully!', 'success');
            onComplete(adminUser, { offerImport: true });
        } catch (err) {
            console.error('Setup error:', err);
            showErr(err.message || 'Failed to initialize database.');
            btn.disabled = false;
            btn.innerHTML = `${icon('checkCircle', 18)} Initialize Medisolle ERP`;
        }
    });

    // Optional restore from JSON on fresh setup
    container.querySelector('#setupRestoreInput')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const { parseAndValidateBackupFile, executeRestore } = await import('../db/backup.js');
        const res = await parseAndValidateBackupFile(file);
        if (!res.valid) {
            showErr(`Invalid backup file: ${res.errors.join(' ')}`);
            e.target.value = '';
            return;
        }
        const ok = await confirmDialog({
            title: 'Restore Backup Snapshot?',
            message: `This will restore ${res.counts.users} users, ${res.counts.equipment} equipment items, ${res.counts.customers} customers, and ${res.counts.rentals} rentals into this device.`,
            confirmText: 'Restore Now'
        });
        if (!ok) { e.target.value = ''; return; }
        await executeRestore(res, null);
        toast('Backup restored! Please log in with your backed-up credentials.', 'success');
        location.reload();
    });
}

/**
 * Render Login Screen
 */
export function renderLoginScreen(container, { onLogin }) {
    container.innerHTML = `
        <div class="auth-screen">
            <div class="auth-card">
                <div class="auth-brand">
                    <img src="./assets/img/logo.svg" alt="Medisolle" class="auth-logo" />
                    <p class="auth-sub">${esc(DEFAULT_SHOP_SETTINGS.subtitle)}</p>
                    <span class="auth-pill">${icon('lock', 13)} Encrypted Local-First Workspace</span>
                </div>

                <form id="loginForm" novalidate>
                    <div class="form-group">
                        <label class="form-label" for="loginUsername">Username</label>
                        <input type="text" id="loginUsername" class="form-control" placeholder="Enter your username" required autocomplete="username" />
                    </div>
                    <div class="form-group">
                        <label class="form-label" for="loginPassword">Password</label>
                        <div class="input-with-btn">
                            <input type="password" id="loginPassword" class="form-control" placeholder="Enter your password" required autocomplete="current-password" />
                            <button type="button" class="input-addon-btn" id="togglePwVis" aria-label="Show password">${icon('eye', 16)}</button>
                        </div>
                    </div>

                    <div id="loginError" class="inline-alert inline-alert-danger hidden"></div>

                    <button type="submit" class="btn btn-primary btn-lg w-full mt-3" id="loginBtn">
                        ${icon('unlock', 18)} Sign In
                    </button>
                </form>

                <div class="auth-footer mt-4">
                    <div><strong>Helpline:</strong> ${esc(DEFAULT_SHOP_SETTINGS.phone_primary)} / ${esc(DEFAULT_SHOP_SETTINGS.phone_secondary)}</div>
                    <div class="mt-1">All customer data stays 100% on this device inside encrypted IndexedDB.</div>
                </div>
            </div>
        </div>
    `;

    const pwInput = container.querySelector('#loginPassword');
    container.querySelector('#togglePwVis').addEventListener('click', () => {
        pwInput.type = pwInput.type === 'password' ? 'text' : 'password';
    });

    const errBox = container.querySelector('#loginError');
    container.querySelector('#loginForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        errBox.classList.add('hidden');
        const username = container.querySelector('#loginUsername').value.trim().toLowerCase();
        const password = pwInput.value;

        if (!username || !password) {
            errBox.textContent = 'Please enter both username and password.';
            errBox.classList.remove('hidden');
            return;
        }

        try {
            const user = await getByIndex('users', 'username', username);
            if (!user || !verifyPassword(password, user)) {
                await logAudit({ action: 'Failed Login', entityType: 'auth', details: `Invalid attempt for username "${username}"`, status: 'Warning' });
                errBox.textContent = 'Invalid username or password.';
                errBox.classList.remove('hidden');
                return;
            }
            if (user.status !== 'Active') {
                errBox.textContent = 'This account has been deactivated. Contact the Administrator.';
                errBox.classList.remove('hidden');
                return;
            }

            user.last_login = new Date().toISOString();
            await putRecord('users', user);
            await logAudit({ user, action: 'Login', entityType: 'auth', entityId: user.user_id, details: `${user.full_name} (${user.role}) logged in` });

            // Check vault unlock status
            const vaultState = await ensureVaultState();
            if (vaultState.exists && !vaultState.unlocked && vaultState.mode === 'passphrase') {
                promptVaultUnlock(user, onLogin);
            } else {
                onLogin(user);
            }
        } catch (err) {
            console.error('Login error:', err);
            errBox.textContent = 'Unable to sign in: ' + (err.message || 'Database error.');
            errBox.classList.remove('hidden');
        }
    });
}

/** Prompt user to unlock AES-256 vault when custom passphrase mode is active */
export function promptVaultUnlock(user, onUnlocked) {
    const modal = openModal({
        title: 'Unlock Encrypted Vault',
        subtitle: 'Enter the Medisolle AES-256 vault passphrase to decrypt customer PII & KYC files on this session.',
        size: 'sm',
        closeOnBackdrop: false,
        body: `
            <form id="vaultUnlockForm">
                <div class="form-group">
                    <label class="form-label" for="vaultPassInput">Vault Passphrase</label>
                    <input type="password" id="vaultPassInput" class="form-control" required autofocus />
                </div>
                <div id="vaultErr" class="inline-alert inline-alert-danger hidden"></div>
            </form>
        `,
        footer: `
            <button type="button" class="btn btn-primary w-full" id="vaultUnlockBtn">${icon('unlock', 16)} Unlock Vault</button>
        `
    });

    const attempt = async () => {
        const val = modal.el.querySelector('#vaultPassInput').value;
        const err = modal.el.querySelector('#vaultErr');
        const vault = await getSetting('vault_config', null);
        if (!unlockVaultWithPassphrase(vault, val)) {
            err.textContent = 'Incorrect passphrase. Please try again.';
            err.classList.remove('hidden');
            return;
        }
        modal.close();
        toast('Encrypted vault unlocked for this session.', 'success');
        onUnlocked(user);
    };

    modal.el.querySelector('#vaultUnlockBtn').addEventListener('click', attempt);
    modal.el.querySelector('#vaultUnlockForm').addEventListener('submit', (e) => {
        e.preventDefault();
        attempt();
    });
}

/** Render Admin Staff User Management panel inside Settings or Modal */
export async function renderUsersManagement(container, currentUser) {
    if (!hasPermission(currentUser, 'users:manage')) {
        container.innerHTML = `<div class="inline-alert inline-alert-danger">Admin privileges required.</div>`;
        return;
    }

    const users = await getAll('users');
    const activeAdmins = users.filter(u => u.role === 'admin' && u.status === 'Active');

    container.innerHTML = `
        <div class="card-header-row">
            <div>
                <h4 class="section-title">Staff &amp; Admin Accounts</h4>
                <p class="section-sub">Control counter staff access. Employees cannot view costs/P&amp;L, edit base prices, or delete records.</p>
            </div>
            <button type="button" class="btn btn-primary btn-sm" id="addUserBtn">
                ${icon('userPlus', 16)} Add User
            </button>
        </div>

        <div class="table-wrap">
            <table class="ms-table">
                <thead>
                    <tr>
                        <th>User</th>
                        <th>Username</th>
                        <th>Role</th>
                        <th>Status</th>
                        <th>Last Login</th>
                        <th class="text-right">Actions</th>
                    </tr>
                </thead>
                <tbody>
                    ${users.map(u => {
                        const isSelf = u.id === currentUser.id;
                        const isLastAdmin = u.role === 'admin' && u.status === 'Active' && activeAdmins.length <= 1;
                        return `
                            <tr>
                                <td>
                                    <div class="user-cell">
                                        <span class="avatar-xs">${esc(initials(u.full_name))}</span>
                                        <div>
                                            <strong>${esc(u.full_name)}</strong> ${isSelf ? '<span class="chip-muted">You</span>' : ''}
                                            <div class="muted text-xs">${esc(u.user_id)}</div>
                                        </div>
                                    </div>
                                </td>
                                <td><code>${esc(u.username)}</code></td>
                                <td><span class="badge ${u.role === 'admin' ? 'badge-admin' : 'badge-staff'}">${esc(roleLabel(u.role))}</span></td>
                                <td><span class="badge ${u.status === 'Active' ? 'badge-available' : 'badge-retired'}">${esc(u.status)}</span></td>
                                <td class="muted text-xs">${u.last_login ? new Date(u.last_login).toLocaleString('en-IN') : 'Never'}</td>
                                <td class="text-right">
                                    <div class="action-group">
                                        <button type="button" class="icon-btn" title="Edit / Reset Password" data-edit-user="${u.id}">${icon('edit', 15)}</button>
                                        ${!isSelf && !isLastAdmin ? `
                                            <button type="button" class="icon-btn icon-btn-danger" title="${u.status === 'Active' ? 'Deactivate' : 'Activate'}" data-toggle-user="${u.id}">
                                                ${icon(u.status === 'Active' ? 'lock' : 'unlock', 15)}
                                            </button>
                                        ` : ''}
                                    </div>
                                </td>
                            </tr>
                        `;
                    }).join('')}
                </tbody>
            </table>
        </div>
    `;

    container.querySelector('#addUserBtn')?.addEventListener('click', () => {
        openUserModal(null, currentUser, () => renderUsersManagement(container, currentUser));
    });

    container.querySelectorAll('[data-edit-user]').forEach(btn => {
        btn.addEventListener('click', () => {
            const id = Number(btn.dataset.editUser);
            const target = users.find(u => u.id === id);
            if (target) openUserModal(target, currentUser, () => renderUsersManagement(container, currentUser));
        });
    });

    container.querySelectorAll('[data-toggle-user]').forEach(btn => {
        btn.addEventListener('click', async () => {
            const id = Number(btn.dataset.toggleUser);
            const target = users.find(u => u.id === id);
            if (!target) return;
            const nextStatus = target.status === 'Active' ? 'Inactive' : 'Active';
            const ok = await confirmDialog({
                title: `${nextStatus === 'Inactive' ? 'Deactivate' : 'Reactivate'} Account?`,
                message: `${target.full_name} (${target.username}) will be marked ${nextStatus}.`,
                confirmText: nextStatus === 'Inactive' ? 'Deactivate' : 'Reactivate',
                variant: nextStatus === 'Inactive' ? 'danger' : 'primary'
            });
            if (!ok) return;
            target.status = nextStatus;
            target.updated_at = new Date().toISOString();
            await putRecord('users', target);
            await logAudit({ user: currentUser, action: 'Update User Status', entityType: 'user', entityId: target.user_id, details: `${target.username} -> ${nextStatus}` });
            notifyCriticalWrite('user_status');
            toast(`Account ${nextStatus.toLowerCase()}.`, 'success');
            renderUsersManagement(container, currentUser);
        });
    });
}

function openUserModal(existing, currentUser, onSaved) {
    const isEdit = Boolean(existing);
    const modal = openModal({
        title: isEdit ? `Edit User — ${existing.username}` : 'Add New Staff / Admin User',
        size: 'md',
        body: `
            <form id="userForm">
                <div class="form-grid-2">
                    <div class="form-group">
                        <label class="form-label">Full Name *</label>
                        <input type="text" id="usrFullName" class="form-control" value="${esc(existing?.full_name || '')}" required />
                    </div>
                    <div class="form-group">
                        <label class="form-label">Username *</label>
                        <input type="text" id="usrUsername" class="form-control" value="${esc(existing?.username || '')}" ${isEdit ? 'readonly' : 'required'} />
                    </div>
                </div>
                <div class="form-grid-2">
                    <div class="form-group">
                        <label class="form-label">Role *</label>
                        <select id="usrRole" class="form-control">
                            <option value="staff" ${existing?.role !== 'admin' ? 'selected' : ''}>Counter Staff (Employee)</option>
                            <option value="admin" ${existing?.role === 'admin' ? 'selected' : ''}>Administrator (Full Access)</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label class="form-label">${isEdit ? 'Reset Password (optional)' : 'Password * (min 6 chars)'}</label>
                        <input type="password" id="usrPassword" class="form-control" minlength="6" ${isEdit ? '' : 'required'} autocomplete="new-password" />
                    </div>
                </div>
                <div id="usrErr" class="inline-alert inline-alert-danger hidden"></div>
            </form>
        `,
        footer: `
            <button type="button" class="btn btn-outline" data-dismiss-modal>Cancel</button>
            <button type="button" class="btn btn-primary" id="saveUserBtn">${isEdit ? 'Save Changes' : 'Create Account'}</button>
        `
    });

    modal.el.querySelector('#saveUserBtn').addEventListener('click', async () => {
        const err = modal.el.querySelector('#usrErr');
        err.classList.add('hidden');
        const fullName = modal.el.querySelector('#usrFullName').value.trim();
        const username = modal.el.querySelector('#usrUsername').value.trim().toLowerCase();
        const role = modal.el.querySelector('#usrRole').value === 'admin' ? 'admin' : 'staff';
        const password = modal.el.querySelector('#usrPassword').value;

        if (!fullName) { err.textContent = 'Full name is required.'; err.classList.remove('hidden'); return; }
        if (!isEdit && (!username || !/^[a-z0-9._-]{3,32}$/.test(username))) {
            err.textContent = 'Username must be 3–32 characters (letters, numbers, dot, dash, underscore).';
            err.classList.remove('hidden'); return;
        }
        if (!isEdit && password.length < 6) {
            err.textContent = 'Password must be at least 6 characters.';
            err.classList.remove('hidden'); return;
        }
        if (isEdit && password && password.length < 6) {
            err.textContent = 'New password must be at least 6 characters.';
            err.classList.remove('hidden'); return;
        }

        const now = new Date().toISOString();
        try {
            if (isEdit) {
                const updated = { ...existing, full_name: fullName, role, updated_at: now };
                if (password) {
                    const { salt, hash, algo } = hashPassword(password);
                    updated.password_salt = salt;
                    updated.password_hash = hash;
                    updated.password_algo = algo;
                }
                await putRecord('users', updated);
                await logAudit({ user: currentUser, action: 'Update User', entityType: 'user', entityId: updated.user_id, details: `Updated ${updated.username} (${role})${password ? ' + password reset' : ''}` });
                toast('User updated.', 'success');
            } else {
                const dup = await getByIndex('users', 'username', username);
                if (dup) {
                    err.textContent = 'That username is already taken.';
                    err.classList.remove('hidden'); return;
                }
                const existingUsers = await getAll('users');
                const ids = new Set(existingUsers.map(u => u.user_id));
                const { salt, hash, algo } = hashPassword(password);
                await addRecord('users', {
                    user_id: generateUserId(ids),
                    username,
                    full_name: fullName,
                    role,
                    status: 'Active',
                    password_salt: salt,
                    password_hash: hash,
                    password_algo: algo,
                    created_at: now,
                    updated_at: now
                });
                await logAudit({ user: currentUser, action: 'Create User', entityType: 'user', details: `Created ${role} account: ${username}` });
                toast(`Created ${roleLabel(role)} account "${username}".`, 'success');
            }
            notifyCriticalWrite('user_saved');
            modal.close();
            if (onSaved) onSaved();
        } catch (ex) {
            err.textContent = ex.message || 'Failed to save user.';
            err.classList.remove('hidden');
        }
    });
}

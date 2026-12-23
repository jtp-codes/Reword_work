/**
 * Medisolle ERP & Rental Management PWA — Main Application Shell & Router
 * Orchestrates IndexedDB boot, first-time setup / login, strict RBAC navigation,
 * desktop sidebar + mobile bottom nav, Service Worker registration, and auto-backup lifecycle.
 */

import {
    attachExitGuard,
    getBackupState,
    handleCriticalWriteBackup,
    initBackupEngine,
    onBackupStatusChange,
    performBackup
} from './db/backup.js';
import { getAll, initDatabase, logAudit, setCriticalWriteHook } from './db/indexeddb.js';
import { renderAlerts } from './modules/alerts.js';
import {
    hasAnyUsers,
    hasPermission,
    isAdmin,
    renderLoginScreen,
    renderSetupWizard,
    roleLabel
} from './modules/auth.js';
import { renderCustomers } from './modules/customers.js';
import { cleanupDashboardCharts, renderDashboard } from './modules/dashboard.js';
import { openEquipmentModal, openQRScanner, renderEquipment } from './modules/equipment.js';
import { renderMaintenance } from './modules/maintenance.js';
import { openRentalBuilderModal, renderRentals } from './modules/rentals.js';
import { openExcelImporterModal, renderReports, renderSettings } from './modules/reports.js';
import { lockVault } from './utils/crypto.js';
import { daysUntil, esc, initials } from './utils/formatters.js';
import { icon } from './utils/icons.js';
import { closeAllModals, getTheme, initTheme, toast, toggleTheme } from './utils/ui.js';

const NAV_ITEMS = [
    { id: 'dashboard', label: 'Dashboard', shortLabel: 'Home', icon: 'dashboard', perm: 'dashboard:view', section: 'Core', mobilePrimary: true },
    { id: 'rentals', label: 'Rental Desk', shortLabel: 'Rentals', icon: 'rentals', perm: 'rentals:view', section: 'Core', mobilePrimary: true },
    { id: 'equipment', label: 'Equipment', shortLabel: 'Assets', icon: 'equipment', perm: 'equipment:view', section: 'Core', mobilePrimary: true },
    { id: 'customers', label: 'Customers & KYC', shortLabel: 'Clients', icon: 'customers', perm: 'customers:view', section: 'Core', mobilePrimary: false },
    { id: 'alerts', label: 'Alert Center', shortLabel: 'Alerts', icon: 'alerts', perm: 'alerts:view', section: 'Operations', mobilePrimary: true, badgeKey: 'alerts' },
    { id: 'maintenance', label: 'BME & Logistics', shortLabel: 'BME', icon: 'maintenance', perm: 'maintenance:view', section: 'Operations', mobilePrimary: false, badgeKey: 'maint' },
    { id: 'reports', label: 'GST & Audit Log', shortLabel: 'Reports', icon: 'reports', perm: 'reports:view', section: 'Admin', mobilePrimary: false },
    { id: 'settings', label: 'Settings & Vault', shortLabel: 'Settings', icon: 'settings', perm: 'settings:view', section: 'Admin', mobilePrimary: false }
];

let currentUser = null;
let currentPage = 'dashboard';
let deferredInstallPrompt = null;

const root = document.getElementById('appRoot');

function registerServiceWorker() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
        navigator.serviceWorker.register('./sw.js', { scope: './' })
            .catch(err => console.warn('SW registration failed:', err));
    }
}

window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    const btn = document.getElementById('pwaInstallBtn');
    if (btn) btn.classList.remove('hidden');
});

window.addEventListener('medisolle:themechange', () => {
    const btn = document.getElementById('themeToggleBtn');
    if (btn) btn.innerHTML = icon(getTheme() === 'dark' ? 'sun' : 'moon', 17);
    if (currentUser && currentPage === 'dashboard') {
        const view = document.getElementById('pageContent');
        if (view) renderDashboard(view, getPageCtx());
    }
});

function getPageCtx() {
    return {
        user: currentUser,
        navigate,
        reload: () => navigate(currentPage),
        actions: {
            openQRScanner: () => openQRScanner({ user: currentUser, navigate, actions: getPageCtx().actions }),
            openNewRental: (opts = {}) => openRentalBuilderModal({
                user: currentUser,
                mode: 'rental',
                preselectEquipmentId: opts.preselectEquipmentId || null,
                actions: getPageCtx().actions,
                onSaved: () => { refreshNavBadges(); if (currentPage === 'rentals' || currentPage === 'dashboard') navigate(currentPage); }
            }),
            openAddEquipment: () => openEquipmentModal(null, {
                user: currentUser,
                onSaved: () => { refreshNavBadges(); navigate(currentPage); }
            }),
            openAddCustomer: () => import('./modules/customers.js').then(m => m.openCustomerModal(null, {
                user: currentUser,
                onSaved: () => navigate(currentPage)
            })),
            openExcelImporter: () => openExcelImporterModal({
                user: currentUser,
                onImported: () => { refreshNavBadges(); navigate(currentPage); }
            })
        }
    };
}

async function refreshNavBadges() {
    if (!currentUser) return;
    try {
        const [rentals, maintLogs] = await Promise.all([getAll('rentals'), getAll('maintenance_logs')]);
        const alertCount = rentals.filter(r => {
            if (r.status !== 'Active') return false;
            const d = daysUntil(r.end_date);
            return d !== null && d <= 3;
        }).length;
        const maintCount = maintLogs.filter(m => m.status === 'Pending').length;

        document.querySelectorAll('[data-badge="alerts"]').forEach(el => {
            el.textContent = alertCount > 0 ? String(alertCount) : '';
            el.classList.toggle('hidden', alertCount === 0);
        });
        document.querySelectorAll('[data-badge="maint"]').forEach(el => {
            el.textContent = maintCount > 0 ? String(maintCount) : '';
            el.classList.toggle('hidden', maintCount === 0);
        });
    } catch {}
}

function updateBackupPill() {
    const pill = document.getElementById('backupStatusPill');
    if (!pill) return;
    const st = getBackupState();
    if (st.linked) {
        pill.className = `status-pill ${st.hasUnsavedChanges ? 'status-pill-warn' : 'status-pill-ok'}`;
        pill.innerHTML = `${icon('folder', 13)} <span>${esc(st.folderName)}${st.hasUnsavedChanges ? ' · Syncing' : ''}</span>`;
        pill.title = st.lastBackupAt ? `Last backup: ${new Date(st.lastBackupAt).toLocaleString('en-IN')}` : 'Backup folder linked';
    } else {
        pill.className = `status-pill ${st.hasUnsavedChanges ? 'status-pill-warn' : 'status-pill-muted'}`;
        pill.innerHTML = `${icon('hardDrive', 13)} <span>${st.hasUnsavedChanges ? 'Backup Pending' : 'Local Mode'}</span>`;
        pill.title = 'Link a backup folder in Settings (Admin) or click Backup & Exit';
    }
}

function renderShell() {
    const allowedNav = NAV_ITEMS.filter(item => hasPermission(currentUser, item.perm));
    const sections = ['Core', 'Operations', 'Admin'];
    const mobilePrimary = allowedNav.filter(i => i.mobilePrimary).slice(0, 4);

    root.innerHTML = `
        <div class="app-shell">
            <div class="drawer-backdrop hidden" id="drawerBackdrop"></div>

            <!-- Desktop Sidebar & Mobile Slide-Over Drawer -->
            <aside class="sidebar" id="sidebar" aria-label="Primary Navigation">
                <div class="sidebar-brand">
                    <img src="./assets/img/logo.svg" alt="Medisolle" class="sidebar-logo" />
                    <button type="button" class="icon-btn sidebar-close-mobile" id="closeDrawerBtn" aria-label="Close menu">${icon('close', 18)}</button>
                </div>

                <div class="sidebar-role-strip">
                    <span class="badge ${isAdmin(currentUser) ? 'badge-admin' : 'badge-staff'}">
                        ${icon('shield', 11)} ${esc(roleLabel(currentUser.role))}
                    </span>
                    <span class="muted text-xs">Local-First</span>
                </div>

                <nav class="sidebar-nav">
                    ${sections.map(sec => {
                        const group = allowedNav.filter(n => n.section === sec);
                        if (!group.length) return '';
                        return `
                            <div class="nav-group">
                                <div class="nav-group-label">${sec}</div>
                                ${group.map(n => `
                                    <button type="button" class="nav-item" data-nav="${n.id}">
                                        <span class="nav-icon">${icon(n.icon, 18)}</span>
                                        <span class="nav-label">${esc(n.label)}</span>
                                        ${n.badgeKey ? `<span class="nav-badge hidden" data-badge="${n.badgeKey}"></span>` : ''}
                                    </button>
                                `).join('')}
                            </div>
                        `;
                    }).join('')}
                </nav>

                <div class="sidebar-footer">
                    ${hasPermission(currentUser, 'import:excel') ? `
                        <button type="button" class="btn btn-outline btn-xs w-full mb-2" id="sidebarImportBtn">
                            ${icon('fileSpreadsheet', 14)} Import Paper Register
                        </button>
                    ` : ''}
                    <div class="sidebar-shop-note">
                        <strong>Thakurli East · 421201</strong>
                        <div>+91 9820141131 / 9820101131</div>
                    </div>
                </div>
            </aside>

            <!-- Main Column -->
            <div class="main-col">
                <header class="topbar">
                    <div class="topbar-left">
                        <button type="button" class="icon-btn mobile-menu-btn" id="openDrawerBtn" aria-label="Open menu">${icon('menu', 20)}</button>
                        <div class="topbar-title-wrap">
                            <span class="topbar-brand-mobile">Medisolle</span>
                            <h1 class="topbar-title" id="topbarTitle">Dashboard</h1>
                        </div>
                    </div>

                    <div class="topbar-right">
                        <button type="button" class="btn btn-primary btn-xs hidden" id="pwaInstallBtn">${icon('download', 13)} Install App</button>
                        <button type="button" class="status-pill status-pill-muted hide-xs" id="backupStatusPill">${icon('hardDrive', 13)} <span>Local Mode</span></button>
                        <button type="button" class="icon-btn" id="globalQrBtn" title="Scan Equipment QR">${icon('scan', 18)}</button>
                        <button type="button" class="icon-btn" id="themeToggleBtn" title="Toggle light/dark theme">${icon(getTheme() === 'dark' ? 'sun' : 'moon', 17)}</button>

                        <div class="user-chip hide-sm">
                            <span class="avatar-xs">${esc(initials(currentUser.full_name))}</span>
                            <div class="user-chip-text">
                                <strong>${esc(currentUser.full_name)}</strong>
                                <span>${esc(roleLabel(currentUser.role))}</span>
                            </div>
                        </div>

                        <button type="button" class="btn btn-outline-danger btn-xs" id="backupExitBtn" title="Save local JSON backup snapshot and sign out">
                            ${icon('logout', 14)} <span class="hide-xs">Backup &amp; Exit</span>
                        </button>
                    </div>
                </header>

                <main class="page-container" id="pageContent" tabindex="-1"></main>
            </div>

            <!-- Mobile Thumb-Friendly Bottom Navigation -->
            <nav class="bottom-nav" aria-label="Mobile Navigation">
                ${mobilePrimary.map(n => `
                    <button type="button" class="bottom-nav-item" data-nav="${n.id}">
                        <span class="bn-icon-wrap">
                            ${icon(n.icon, 20)}
                            ${n.badgeKey ? `<span class="bn-badge hidden" data-badge="${n.badgeKey}"></span>` : ''}
                        </span>
                        <span>${esc(n.shortLabel)}</span>
                    </button>
                `).join('')}
                <button type="button" class="bottom-nav-item" id="mobileMoreBtn">
                    <span class="bn-icon-wrap">${icon('more', 20)}</span>
                    <span>More</span>
                </button>
            </nav>
        </div>
    `;

    // Drawer helpers
    const sidebar = document.getElementById('sidebar');
    const backdrop = document.getElementById('drawerBackdrop');
    const openDrawer = () => { sidebar.classList.add('open'); backdrop.classList.remove('hidden'); };
    const closeDrawer = () => { sidebar.classList.remove('open'); backdrop.classList.add('hidden'); };

    document.getElementById('openDrawerBtn').addEventListener('click', openDrawer);
    document.getElementById('mobileMoreBtn').addEventListener('click', openDrawer);
    document.getElementById('closeDrawerBtn').addEventListener('click', closeDrawer);
    backdrop.addEventListener('click', closeDrawer);

    document.querySelectorAll('[data-nav]').forEach(btn => {
        btn.addEventListener('click', () => {
            closeDrawer();
            navigate(btn.dataset.nav);
        });
    });

    document.getElementById('globalQrBtn').addEventListener('click', () => {
        openQRScanner({ user: currentUser, navigate, actions: getPageCtx().actions });
    });
    document.getElementById('themeToggleBtn').addEventListener('click', toggleTheme);
    document.getElementById('backupStatusPill')?.addEventListener('click', () => {
        if (hasPermission(currentUser, 'settings:view')) navigate('settings');
        else toast('Backups are managed by the Administrator.', 'info');
    });
    document.getElementById('sidebarImportBtn')?.addEventListener('click', () => {
        closeDrawer();
        openExcelImporterModal({ user: currentUser, onImported: () => { refreshNavBadges(); navigate(currentPage); } });
    });
    document.getElementById('pwaInstallBtn')?.addEventListener('click', async () => {
        if (!deferredInstallPrompt) return;
        deferredInstallPrompt.prompt();
        await deferredInstallPrompt.userChoice;
        deferredInstallPrompt = null;
        document.getElementById('pwaInstallBtn')?.classList.add('hidden');
    });

    document.getElementById('backupExitBtn').addEventListener('click', handleBackupAndExit);

    if (deferredInstallPrompt) {
        document.getElementById('pwaInstallBtn')?.classList.remove('hidden');
    }

    updateBackupPill();
}

async function handleBackupAndExit() {
    const user = currentUser;
    try {
        const res = await performBackup({ reason: 'logout_exit', allowDownloadFallback: true, user });
        if (res.mode === 'folder') {
            toast(`Backed up to "${res.folderName}/${res.filename}". Signing out…`, 'success');
        } else {
            toast(`Downloaded backup "${res.filename}". Signing out…`, 'success');
        }
    } catch (err) {
        console.warn('Backup on exit skipped:', err);
    }

    await logAudit({ user, action: 'Backup & Exit', entityType: 'auth', entityId: user?.user_id, details: 'User signed out cleanly' });
    cleanupDashboardCharts();
    closeAllModals();
    lockVault();
    currentUser = null;
    setTimeout(() => showAuthGate(), 350);
}

/** Strict RBAC-checked router */
export async function navigate(pageId) {
    const item = NAV_ITEMS.find(n => n.id === pageId) || NAV_ITEMS[0];
    if (!hasPermission(currentUser, item.perm)) {
        toast('Access denied for your role.', 'error');
        return navigate('dashboard');
    }

    cleanupDashboardCharts();
    currentPage = item.id;
    location.hash = `#/${item.id}`;

    document.getElementById('topbarTitle').textContent = item.label;
    document.querySelectorAll('[data-nav]').forEach(el => {
        el.classList.toggle('active', el.dataset.nav === item.id);
    });

    const content = document.getElementById('pageContent');
    if (!content) return;
    content.innerHTML = `<div class="loading-view">Loading ${esc(item.label)}…</div>`;
    const ctx = getPageCtx();

    try {
        switch (item.id) {
            case 'dashboard': await renderDashboard(content, ctx); break;
            case 'equipment': await renderEquipment(content, ctx); break;
            case 'customers': await renderCustomers(content, ctx); break;
            case 'rentals': await renderRentals(content, ctx); break;
            case 'alerts': await renderAlerts(content, ctx); break;
            case 'maintenance': await renderMaintenance(content, ctx); break;
            case 'reports': await renderReports(content, ctx); break;
            case 'settings': await renderSettings(content, { user: currentUser, onBackupUpdated: updateBackupPill }); break;
            default: await renderDashboard(content, ctx);
        }
    } catch (err) {
        console.error(`Route error (${item.id}):`, err);
        content.innerHTML = `<div class="ms-card"><div class="inline-alert inline-alert-danger">Error loading view: ${esc(err.message)}</div></div>`;
    }

    await refreshNavBadges();
}

async function enterApp(user, { offerImport = false } = {}) {
    currentUser = user;
    renderShell();

    // Automatic silent startup snapshot if a local backup folder is already linked & permitted
    performBackup({ reason: 'startup', allowDownloadFallback: false, silent: true, user }).catch(() => {});

    const hashPage = (location.hash || '').replace(/^#\/?/, '').trim();
    const initial = NAV_ITEMS.some(n => n.id === hashPage && hasPermission(user, n.perm)) ? hashPage : 'dashboard';
    await navigate(initial);

    if (offerImport && hasPermission(user, 'import:excel')) {
        toast('Tip: Import your Excel/CSV paper register anytime from Settings → Excel Importer.', 'info', 5200);
    }
}

async function showAuthGate() {
    const initialized = await hasAnyUsers();
    if (!initialized) {
        renderSetupWizard(root, { onComplete: (adminUser, opts) => enterApp(adminUser, opts) });
    } else {
        renderLoginScreen(root, { onLogin: (user) => enterApp(user) });
    }
}

async function bootstrap() {
    initTheme();
    registerServiceWorker();
    attachExitGuard();
    onBackupStatusChange(() => updateBackupPill());
    setCriticalWriteHook(handleCriticalWriteBackup);

    try {
        await initDatabase();
        await initBackupEngine();
        await showAuthGate();
    } catch (err) {
        console.error('Bootstrap failed:', err);
        root.innerHTML = `
            <div class="auth-screen">
                <div class="auth-card">
                    <h2 class="text-danger">Unable to Start Medisolle ERP</h2>
                    <p class="mt-2">${esc(err.message || 'IndexedDB is blocked or unavailable in this browser context.')}</p>
                    <p class="muted text-sm mt-2">Ensure cookies/site storage are allowed and avoid restricted incognito frames.</p>
                </div>
            </div>
        `;
    }
}

window.addEventListener('hashchange', () => {
    if (!currentUser) return;
    const h = (location.hash || '').replace(/^#\/?/, '').trim();
    if (h && h !== currentPage && NAV_ITEMS.some(n => n.id === h)) {
        navigate(h);
    }
});

bootstrap();

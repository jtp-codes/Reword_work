/**
 * Admin Reports, GSTR-1 Excel Export, Audit Log, Excel Importer, Backup & System Settings
 * Strictly protected by Admin RBAC permissions.
 */

import {
    executeRestore,
    getBackupState,
    linkBackupFolder,
    parseAndValidateBackupFile,
    performBackup,
    requestFolderPermission,
    unlinkBackupFolder
} from '../db/backup.js';
import { commitRegisterImport, downloadImportTemplate, parseAndValidateRegister } from '../db/importer.js';
import {
    getAll,
    getSetting,
    getShopSettings,
    logAudit,
    saveShopSettings,
    setSetting,
    wipeAllData
} from '../db/indexeddb.js';
import { INDIAN_STATES } from '../utils/config.js';
import { isVaultUnlocked, rewrapVaultConfig, unlockVaultWithPassphrase } from '../utils/crypto.js';
import { esc, formatDate, formatDateTime, formatINR, isValidGSTIN, round2 } from '../utils/formatters.js';
import { icon } from '../utils/icons.js';
import { confirmDialog, debounce, emptyState, openModal, toast, triggerDownload } from '../utils/ui.js';
import { hasPermission, renderUsersManagement } from './auth.js';

let reportTab = 'gstr1';
let settingsTab = 'shop';

/* ============================================================================
 * 1. REPORTS & AUDIT LOG PAGE (Admin Only)
 * ========================================================================== */

export async function renderReports(container, { user }) {
    if (!hasPermission(user, 'reports:view')) {
        container.innerHTML = `<div class="ms-card"><div class="inline-alert inline-alert-danger">Access Restricted: Only Administrators can view GSTR-1 Tax Exports and Audit Logs.</div></div>`;
        return;
    }

    container.innerHTML = `
        <div class="page-head">
            <div>
                <h2 class="page-title">GST Reports &amp; Audit Log</h2>
                <p class="page-subtitle">GSTR-1 Excel workbooks for your Chartered Accountant and immutable local activity logs</p>
            </div>
        </div>

        <div class="tabs-bar">
            <button type="button" class="tab-btn ${reportTab === 'gstr1' ? 'active' : ''}" data-rtab="gstr1">${icon('fileSpreadsheet', 15)} GSTR-1 Export</button>
            <button type="button" class="tab-btn ${reportTab === 'audit' ? 'active' : ''}" data-rtab="audit">${icon('shield', 15)} Audit Log</button>
        </div>

        <div id="reportsBody"></div>
    `;

    container.querySelectorAll('[data-rtab]').forEach(btn => {
        btn.addEventListener('click', () => {
            reportTab = btn.dataset.rtab;
            renderReports(container, { user });
        });
    });

    const body = container.querySelector('#reportsBody');
    if (reportTab === 'audit') {
        await renderAuditTab(body);
    } else {
        await renderGSTR1Tab(body, user);
    }
}

async function renderGSTR1Tab(container, user) {
    const now = new Date();
    const firstOfMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const rentals = await getAll('rentals');

    container.innerHTML = `
        <div class="ms-card mb-4">
            <div class="card-header-row">
                <div>
                    <h4 class="section-title">GSTR-1 / Chartered Accountant Handoff (.xlsx)</h4>
                    <p class="section-sub">Generates 5 sheets: <code>Summary</code>, <code>B2B</code>, <code>B2CS</code>, <code>HSN_Summary</code>, and <code>Deposits_Ledger</code> (deposits strictly excluded from GST revenue)</p>
                </div>
                <button type="button" class="btn btn-primary btn-sm" id="exportGstrBtn">${icon('download', 16)} Export GSTR-1 (.xlsx)</button>
            </div>
            <div class="filter-bar">
                <div class="form-group mb-0">
                    <label class="form-label">From Date</label>
                    <input type="date" id="gstFrom" class="form-control" value="${firstOfMonth}" />
                </div>
                <div class="form-group mb-0">
                    <label class="form-label">To Date</label>
                    <input type="date" id="gstTo" class="form-control" value="${today}" />
                </div>
                <label class="checkbox-row align-self-end pb-2">
                    <input type="checkbox" id="gstOnlyTax" />
                    <span>Taxable (GST) invoices only</span>
                </label>
            </div>
            <div id="gstSummaryCards" class="kpi-grid kpi-grid-4 mt-4"></div>
            <div id="gstPreviewWrap" class="mt-4"></div>
        </div>
    `;

    const computeFiltered = () => {
        const from = container.querySelector('#gstFrom').value;
        const to = container.querySelector('#gstTo').value;
        const onlyTax = container.querySelector('#gstOnlyTax').checked;
        return rentals.filter(r => {
            const dt = String(r.start_date || r.created_at || '').slice(0, 10);
            if (from && dt < from) return false;
            if (to && dt > to) return false;
            if (onlyTax && !r.gst_applicable) return false;
            return true;
        });
    };

    const draw = () => {
        const rows = computeFiltered();
        const taxable = rows.reduce((s, r) => s + (Number(r.taxable_value) || 0), 0);
        const cgst = rows.reduce((s, r) => s + (Number(r.cgst_amount) || 0), 0);
        const sgst = rows.reduce((s, r) => s + (Number(r.sgst_amount) || 0), 0);
        const igst = rows.reduce((s, r) => s + (Number(r.igst_amount) || 0), 0);
        const deposits = rows.reduce((s, r) => s + (Number(r.security_deposit) || 0), 0);

        container.querySelector('#gstSummaryCards').innerHTML = `
            <div class="kpi-card kpi-blue"><div class="kpi-label">Invoices / Contracts</div><div class="kpi-value tabular">${rows.length}</div><div class="kpi-sub">${rows.filter(r => r.customer_gstin).length} B2B · ${rows.filter(r => !r.customer_gstin).length} B2C</div></div>
            <div class="kpi-card kpi-teal"><div class="kpi-label">Taxable Value</div><div class="kpi-value tabular">${formatINR(taxable, false)}</div><div class="kpi-sub">Excl. deposits &amp; tax</div></div>
            <div class="kpi-card kpi-green"><div class="kpi-label">Total GST Liability</div><div class="kpi-value tabular">${formatINR(cgst + sgst + igst, false)}</div><div class="kpi-sub">CGST ${formatINR(cgst, false)} · SGST ${formatINR(sgst, false)} · IGST ${formatINR(igst, false)}</div></div>
            <div class="kpi-card kpi-indigo"><div class="kpi-label">Deposits (Non-Tax)</div><div class="kpi-value tabular">${formatINR(deposits, false)}</div><div class="kpi-sub">Refundable liability</div></div>
        `;

        const wrap = container.querySelector('#gstPreviewWrap');
        if (rows.length === 0) {
            wrap.innerHTML = emptyState('fileSpreadsheet', 'No invoices in selected date range', 'Adjust the date range or create rentals to export GSTR-1.');
            return;
        }
        wrap.innerHTML = `
            <div class="table-wrap">
                <table class="ms-table">
                    <thead>
                        <tr>
                            <th>Invoice / Rental</th>
                            <th>Date</th>
                            <th>Customer / GSTIN</th>
                            <th>Type</th>
                            <th class="text-right">Taxable</th>
                            <th class="text-right">CGST</th>
                            <th class="text-right">SGST</th>
                            <th class="text-right">IGST</th>
                            <th class="text-right">Grand Total</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${rows.map(r => `
                            <tr>
                                <td class="mono text-xs"><strong>${esc(r.invoice_no || r.rental_id)}</strong></td>
                                <td class="tabular text-xs">${formatDate(r.start_date)}</td>
                                <td><strong>${esc(r.customer_name)}</strong><div class="muted text-xs">${esc(r.customer_gstin || 'B2C / Unregistered')}</div></td>
                                <td><span class="chip-muted">${esc(r.supply_type === 'INTER-STATE' ? 'IGST' : 'Intra')}</span></td>
                                <td class="text-right tabular">${formatINR(r.taxable_value)}</td>
                                <td class="text-right tabular">${formatINR(r.cgst_amount)}</td>
                                <td class="text-right tabular">${formatINR(r.sgst_amount)}</td>
                                <td class="text-right tabular">${formatINR(r.igst_amount)}</td>
                                <td class="text-right tabular"><strong>${formatINR(r.grand_total)}</strong></td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            </div>
        `;
    };

    ['#gstFrom', '#gstTo', '#gstOnlyTax'].forEach(s => container.querySelector(s).addEventListener('change', draw));
    draw();

    container.querySelector('#exportGstrBtn').addEventListener('click', async () => {
        if (!window.XLSX) { toast('SheetJS not loaded.', 'error'); return; }
        const rows = computeFiltered();
        const from = container.querySelector('#gstFrom').value;
        const to = container.querySelector('#gstTo').value;
        const shop = await getShopSettings();

        const b2b = rows.filter(r => Boolean(r.customer_gstin && r.customer_gstin.trim())).map(r => ({
            GSTIN: r.customer_gstin,
            Customer_Name: r.customer_name,
            Invoice_No: r.invoice_no || r.rental_id,
            Invoice_Date: formatDate(r.start_date),
            Place_Of_Supply: `${r.customer_state_code || '27'}-${r.customer_state || 'Maharashtra'}`,
            Supply_Type: r.supply_type || 'INTRA-STATE',
            GST_Rate_Pct: r.gst_rate || 0,
            Taxable_Value: round2(r.taxable_value),
            CGST: round2(r.cgst_amount),
            SGST: round2(r.sgst_amount),
            IGST: round2(r.igst_amount),
            Invoice_Value: round2(r.grand_total)
        }));

        const b2cs = rows.filter(r => !(r.customer_gstin && r.customer_gstin.trim())).map(r => ({
            Invoice_No: r.invoice_no || r.rental_id,
            Date: formatDate(r.start_date),
            Customer_Name: r.customer_name,
            Place_Of_Supply: `${r.customer_state_code || '27'}-${r.customer_state || 'Maharashtra'}`,
            Supply_Type: r.supply_type || 'INTRA-STATE',
            GST_Rate_Pct: r.gst_rate || 0,
            Taxable_Value: round2(r.taxable_value),
            CGST: round2(r.cgst_amount),
            SGST: round2(r.sgst_amount),
            IGST: round2(r.igst_amount),
            Invoice_Value: round2(r.grand_total)
        }));

        const hsnBuckets = {};
        rows.forEach(r => {
            const items = r.rental_items || [];
            const itemsSum = items.reduce((s, i) => s + (Number(i.subtotal) || 0), 0) || 1;
            items.forEach(it => {
                const code = it.hsn_sac || r.hsn_sac || '9973';
                const ratio = (Number(it.subtotal) || 0) / itemsSum;
                if (!hsnBuckets[code]) {
                    hsnBuckets[code] = { HSN_SAC: code, Total_Qty: 0, Taxable_Value: 0, CGST: 0, SGST: 0, IGST: 0 };
                }
                hsnBuckets[code].Total_Qty += Number(it.duration) || 1;
                hsnBuckets[code].Taxable_Value = round2(hsnBuckets[code].Taxable_Value + (Number(r.taxable_value) || 0) * ratio);
                hsnBuckets[code].CGST = round2(hsnBuckets[code].CGST + (Number(r.cgst_amount) || 0) * ratio);
                hsnBuckets[code].SGST = round2(hsnBuckets[code].SGST + (Number(r.sgst_amount) || 0) * ratio);
                hsnBuckets[code].IGST = round2(hsnBuckets[code].IGST + (Number(r.igst_amount) || 0) * ratio);
            });
        });

        const deposits = rows.filter(r => Number(r.security_deposit) > 0).map(r => ({
            Rental_ID: r.rental_id,
            Customer_Name: r.customer_name,
            Start_Date: formatDate(r.start_date),
            Status: r.status,
            Deposit_Held_INR: round2(r.security_deposit),
            Refunded_INR: round2(r.return_settlement?.refund_to_customer || 0),
            Tax_Note: 'NON-TAXABLE REFUNDABLE LIABILITY'
        }));

        const summary = [
            { Metric: 'Business Name', Value: shop.business_name },
            { Metric: 'GSTIN', Value: shop.gstin || 'Not Configured' },
            { Metric: 'Period', Value: `${from} to ${to}` },
            { Metric: 'Total Invoices / Contracts', Value: rows.length },
            { Metric: 'B2B Count', Value: b2b.length },
            { Metric: 'B2CS Count', Value: b2cs.length },
            { Metric: 'Total Taxable Value (INR)', Value: round2(rows.reduce((s, r) => s + (Number(r.taxable_value) || 0), 0)) },
            { Metric: 'Total CGST (INR)', Value: round2(rows.reduce((s, r) => s + (Number(r.cgst_amount) || 0), 0)) },
            { Metric: 'Total SGST (INR)', Value: round2(rows.reduce((s, r) => s + (Number(r.sgst_amount) || 0), 0)) },
            { Metric: 'Total IGST (INR)', Value: round2(rows.reduce((s, r) => s + (Number(r.igst_amount) || 0), 0)) },
            { Metric: 'Total Invoice Value (INR)', Value: round2(rows.reduce((s, r) => s + (Number(r.grand_total) || 0), 0)) },
            { Metric: 'Security Deposits (Non-Taxable Liability)', Value: round2(rows.reduce((s, r) => s + (Number(r.security_deposit) || 0), 0)) }
        ];

        const wb = window.XLSX.utils.book_new();
        window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(summary), 'Summary');
        window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(b2b.length ? b2b : [{ Note: 'No B2B invoices in period' }]), 'B2B');
        window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(b2cs.length ? b2cs : [{ Note: 'No B2CS invoices in period' }]), 'B2CS');
        window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(Object.values(hsnBuckets).length ? Object.values(hsnBuckets) : [{ Note: 'No HSN rows' }]), 'HSN_Summary');
        window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(deposits.length ? deposits : [{ Note: 'No deposits in period' }]), 'Deposits_Ledger');

        const buf = window.XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
        triggerDownload(
            new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
            `Medisolle_GSTR1_${from}_to_${to}.xlsx`
        );
        await logAudit({ user, action: 'Export GSTR-1 Excel', entityType: 'report', details: `${from} to ${to} (${rows.length} rows)` });
        toast('GSTR-1 Excel workbook exported!', 'success');
    });
}

async function renderAuditTab(container) {
    const logs = await getAll('audit_logs');
    const sorted = [...logs].sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
    const users = [...new Set(sorted.map(l => l.username).filter(Boolean))];

    container.innerHTML = `
        <div class="ms-card">
            <div class="card-header-row">
                <div>
                    <h4 class="section-title">Immutable Local Audit Log (${sorted.length})</h4>
                    <p class="section-sub">Tracks logins, price changes, rentals, returns, KYC updates, imports, backups &amp; sanitization sign-offs. Individual entries cannot be deleted.</p>
                </div>
                <button type="button" class="btn btn-outline btn-sm" id="exportAuditBtn">${icon('download', 15)} Export CSV</button>
            </div>
            <div class="filter-bar">
                <div class="search-box">
                    ${icon('search', 16)}
                    <input type="text" id="auditSearch" class="form-control" placeholder="Search action, entity ID, details, or user..." />
                </div>
                <select id="auditUserFilter" class="form-control filter-select">
                    <option value="">All Users</option>
                    ${users.map(u => `<option value="${esc(u)}">${esc(u)}</option>`).join('')}
                </select>
            </div>
            <div id="auditTableWrap"></div>
        </div>
    `;

    const draw = () => {
        const q = (container.querySelector('#auditSearch').value || '').toLowerCase().trim();
        const uFilter = container.querySelector('#auditUserFilter').value;
        const filtered = sorted.filter(l => {
            if (uFilter && l.username !== uFilter) return false;
            if (q && !`${l.action} ${l.entity_type} ${l.entity_id} ${l.details} ${l.username}`.toLowerCase().includes(q)) return false;
            return true;
        });

        const wrap = container.querySelector('#auditTableWrap');
        if (filtered.length === 0) {
            wrap.innerHTML = emptyState('shield', 'No matching audit entries', 'Try adjusting filters.');
            return;
        }
        wrap.innerHTML = `
            <div class="table-wrap">
                <table class="ms-table">
                    <thead>
                        <tr><th>Timestamp</th><th>User</th><th>Action</th><th>Entity</th><th>Details</th></tr>
                    </thead>
                    <tbody>
                        ${filtered.slice(0, 300).map(l => `
                            <tr>
                                <td class="tabular text-xs">${formatDateTime(l.timestamp)}</td>
                                <td><strong>${esc(l.username)}</strong><div class="muted text-xs">${esc(l.user_role || '')}</div></td>
                                <td><span class="chip-muted">${esc(l.action)}</span></td>
                                <td class="mono text-xs">${esc(l.entity_id || l.entity_type || '—')}</td>
                                <td class="text-xs">${esc(l.details || '')}</td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            </div>
            ${filtered.length > 300 ? `<p class="muted text-xs mt-2">Showing latest 300 of ${filtered.length} entries. Export CSV for the full log.</p>` : ''}
        `;
    };

    container.querySelector('#auditSearch').addEventListener('input', debounce(draw, 120));
    container.querySelector('#auditUserFilter').addEventListener('change', draw);
    container.querySelector('#exportAuditBtn').addEventListener('click', () => {
        const header = 'Timestamp,Username,Role,Action,Entity_Type,Entity_ID,Status,Details\n';
        const csvEscape = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const body = sorted.map(l => [l.timestamp, l.username, l.user_role, l.action, l.entity_type, l.entity_id, l.status, l.details].map(csvEscape).join(',')).join('\n');
        triggerDownload(new Blob([header + body], { type: 'text/csv;charset=utf-8;' }), `Medisolle_AuditLog_${new Date().toISOString().slice(0, 10)}.csv`);
        toast('Audit log CSV downloaded.', 'success');
    });
    draw();
}

/* ============================================================================
 * 2. SETTINGS, BACKUP, IMPORTER, USERS & VAULT (Admin Only)
 * ========================================================================== */

export async function renderSettings(container, { user, onBackupUpdated }) {
    if (!hasPermission(user, 'settings:view')) {
        container.innerHTML = `<div class="ms-card"><div class="inline-alert inline-alert-danger">Access Restricted: Settings, Backups &amp; User Management require Administrator privileges.</div></div>`;
        return;
    }

    container.innerHTML = `
        <div class="page-head">
            <div>
                <h2 class="page-title">Settings &amp; Data Vault</h2>
                <p class="page-subtitle">Shop GST/UPI profile, local folder auto-backup, Excel paper-register import, staff accounts &amp; AES-256 vault</p>
            </div>
        </div>

        <div class="tabs-bar">
            <button type="button" class="tab-btn ${settingsTab === 'shop' ? 'active' : ''}" data-stab="shop">${icon('settings', 15)} Shop &amp; GST</button>
            <button type="button" class="tab-btn ${settingsTab === 'backup' ? 'active' : ''}" data-stab="backup">${icon('hardDrive', 15)} Local Backup &amp; Restore</button>
            <button type="button" class="tab-btn ${settingsTab === 'import' ? 'active' : ''}" data-stab="import">${icon('fileSpreadsheet', 15)} Excel Importer</button>
            <button type="button" class="tab-btn ${settingsTab === 'users' ? 'active' : ''}" data-stab="users">${icon('customers', 15)} Staff Users</button>
            <button type="button" class="tab-btn ${settingsTab === 'security' ? 'active' : ''}" data-stab="security">${icon('lock', 15)} Encryption &amp; Danger Zone</button>
        </div>

        <div id="settingsBody"></div>
    `;

    container.querySelectorAll('[data-stab]').forEach(btn => {
        btn.addEventListener('click', () => {
            settingsTab = btn.dataset.stab;
            renderSettings(container, { user, onBackupUpdated });
        });
    });

    const body = container.querySelector('#settingsBody');
    if (settingsTab === 'backup') {
        await renderBackupPanel(body, user, onBackupUpdated);
    } else if (settingsTab === 'import') {
        renderImporterInline(body, user);
    } else if (settingsTab === 'users') {
        const card = document.createElement('div');
        card.className = 'ms-card';
        body.appendChild(card);
        await renderUsersManagement(card, user);
    } else if (settingsTab === 'security') {
        await renderSecurityPanel(body, user);
    } else {
        await renderShopProfilePanel(body, user);
    }
}

async function renderShopProfilePanel(container, user) {
    const shop = await getShopSettings();
    const stateOpts = INDIAN_STATES.map(s =>
        `<option value="${esc(s.name)}" data-code="${s.code}" ${(shop.state_code || '27') === s.code ? 'selected' : ''}>${esc(s.name)} (${s.code})</option>`
    ).join('');

    container.innerHTML = `
        <form id="shopForm" class="ms-card">
            <h4 class="section-title mb-3">Business Identity &amp; Invoice Header</h4>
            <div class="form-grid-2">
                <div class="form-group"><label class="form-label">Business Name</label><input id="sName" class="form-control" value="${esc(shop.business_name)}" /></div>
                <div class="form-group"><label class="form-label">Subtitle</label><input id="sSub" class="form-control" value="${esc(shop.subtitle)}" /></div>
                <div class="form-group"><label class="form-label">Owners / Proprietors</label><input id="sOwners" class="form-control" value="${esc(shop.owners)}" /></div>
                <div class="form-group"><label class="form-label">Tagline</label><input id="sTagline" class="form-control" value="${esc(shop.tagline)}" /></div>
                <div class="form-group"><label class="form-label">Address Line 1</label><input id="sAddr1" class="form-control" value="${esc(shop.address_line1)}" /></div>
                <div class="form-group"><label class="form-label">Address Line 2</label><input id="sAddr2" class="form-control" value="${esc(shop.address_line2)}" /></div>
            </div>
            <div class="form-grid-3">
                <div class="form-group"><label class="form-label">PIN Code</label><input id="sPin" class="form-control tabular" value="${esc(shop.pincode)}" /></div>
                <div class="form-group"><label class="form-label">State (Place of Supply)</label><select id="sState" class="form-control">${stateOpts}</select></div>
                <div class="form-group"><label class="form-label">Shop GSTIN</label><input id="sGstin" class="form-control uppercase" maxlength="15" value="${esc(shop.gstin)}" placeholder="27ABCDE1234F1Z5" /></div>
            </div>
            <div class="form-grid-3">
                <div class="form-group"><label class="form-label">Primary Helpline</label><input id="sPhone1" class="form-control" value="${esc(shop.phone_primary)}" /></div>
                <div class="form-group"><label class="form-label">Secondary Helpline</label><input id="sPhone2" class="form-control" value="${esc(shop.phone_secondary)}" /></div>
                <div class="form-group"><label class="form-label">Email</label><input id="sEmail" class="form-control" type="email" value="${esc(shop.email)}" /></div>
            </div>

            <div class="form-section-title mt-3">${icon('qr', 14)} UPI Payment QR &amp; Bank Details (for PDF Invoices)</div>
            <div class="form-grid-3">
                <div class="form-group"><label class="form-label">UPI ID (VPA)</label><input id="sUpi" class="form-control" value="${esc(shop.upi_id)}" placeholder="medisolle@okaxis" /></div>
                <div class="form-group"><label class="form-label">UPI Payee Name</label><input id="sUpiName" class="form-control" value="${esc(shop.upi_payee_name)}" /></div>
                <div class="form-group"><label class="form-label">Default GST Rate (%)</label><select id="sGstRate" class="form-control">${[0, 5, 12, 18].map(r => `<option value="${r}" ${Number(shop.default_gst_rate) === r ? 'selected' : ''}>${r}%</option>`).join('')}</select></div>
            </div>
            <div class="form-grid-3">
                <div class="form-group"><label class="form-label">Bank Name</label><input id="sBank" class="form-control" value="${esc(shop.bank_name)}" /></div>
                <div class="form-group"><label class="form-label">Account Number</label><input id="sBankAc" class="form-control mono" value="${esc(shop.bank_account)}" /></div>
                <div class="form-group"><label class="form-label">IFSC Code</label><input id="sBankIfsc" class="form-control uppercase" value="${esc(shop.bank_ifsc)}" /></div>
            </div>

            <div class="form-section-title mt-3">${icon('whatsapp', 14)} Invoice Terms &amp; WhatsApp Reminder Template</div>
            <div class="form-group">
                <label class="form-label">PDF Terms &amp; Conditions</label>
                <textarea id="sTerms" class="form-control" rows="5">${esc(shop.invoice_terms)}</textarea>
            </div>
            <div class="form-group">
                <label class="form-label">WhatsApp Template <span class="muted text-xs">(tokens: {{customer_name}}, {{rental_id}}, {{items}}, {{status_line}}, {{due_date}}, {{shop_phone}})</span></label>
                <textarea id="sWaTpl" class="form-control" rows="3">${esc(shop.whatsapp_reminder_template)}</textarea>
            </div>

            <div class="text-right">
                <button type="submit" class="btn btn-primary">${icon('checkCircle', 16)} Save Shop Settings</button>
            </div>
        </form>
    `;

    container.querySelector('#shopForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const gstin = container.querySelector('#sGstin').value.trim().toUpperCase();
        if (!isValidGSTIN(gstin)) {
            toast('Invalid GSTIN format (must be 15 characters).', 'error');
            return;
        }
        const stateSel = container.querySelector('#sState');
        await saveShopSettings({
            business_name: container.querySelector('#sName').value.trim(),
            subtitle: container.querySelector('#sSub').value.trim(),
            owners: container.querySelector('#sOwners').value.trim(),
            tagline: container.querySelector('#sTagline').value.trim(),
            address_line1: container.querySelector('#sAddr1').value.trim(),
            address_line2: container.querySelector('#sAddr2').value.trim(),
            pincode: container.querySelector('#sPin').value.trim(),
            state: stateSel.value,
            state_code: stateSel.selectedOptions[0]?.dataset.code || '27',
            gstin,
            phone_primary: container.querySelector('#sPhone1').value.trim(),
            phone_secondary: container.querySelector('#sPhone2').value.trim(),
            email: container.querySelector('#sEmail').value.trim(),
            upi_id: container.querySelector('#sUpi').value.trim(),
            upi_payee_name: container.querySelector('#sUpiName').value.trim(),
            default_gst_rate: Number(container.querySelector('#sGstRate').value) || 18,
            bank_name: container.querySelector('#sBank').value.trim(),
            bank_account: container.querySelector('#sBankAc').value.trim(),
            bank_ifsc: container.querySelector('#sBankIfsc').value.trim().toUpperCase(),
            invoice_terms: container.querySelector('#sTerms').value,
            whatsapp_reminder_template: container.querySelector('#sWaTpl').value
        });
        await logAudit({ user, action: 'Update Shop Settings', entityType: 'settings', details: 'Updated business/GST/UPI settings' });
        toast('Shop & GST settings saved!', 'success');
    });
}

async function renderBackupPanel(container, user, onBackupUpdated) {
    const shop = await getShopSettings();
    const state = getBackupState();

    container.innerHTML = `
        <div class="split-grid">
            <div class="ms-card">
                <h4 class="section-title">${icon('folder', 16)} Local Folder Auto-Backup</h4>
                <p class="section-sub">Link a secondary local folder (e.g., <code>D:\\Medisolle_Backups</code> or a USB drive) once using the browser File System Access API. Timestamped JSON snapshots save automatically on startup, critical writes, and exit.</p>

                <div class="status-box mt-3">
                    <div><strong>API Support:</strong> ${state.supported ? '<span class="text-success">Supported (Chrome / Edge)</span>' : '<span class="text-warning">Fallback Download Mode</span>'}</div>
                    <div><strong>Linked Folder:</strong> ${state.linked ? `<span class="badge badge-available">${esc(state.folderName)}</span>` : '<span class="muted">Not linked yet</span>'}</div>
                    <div><strong>Last Backup:</strong> ${state.lastBackupAt ? `${formatDateTime(state.lastBackupAt)} (${esc(state.lastBackupMode)})` : 'Never'}</div>
                </div>

                <label class="checkbox-row mt-3">
                    <input type="checkbox" id="bkAutoWrite" ${shop.auto_backup_on_write !== false ? 'checked' : ''} />
                    <span>Auto-export snapshot after every critical write (rental, return, equipment, customer)</span>
                </label>
                <label class="checkbox-row mt-2">
                    <input type="checkbox" id="bkIncludeKyc" ${shop.include_kyc_in_backup !== false ? 'checked' : ''} />
                    <span>Include encrypted KYC photos/prescriptions inside JSON backup</span>
                </label>

                <div class="action-row mt-4">
                    ${state.supported ? `<button type="button" class="btn btn-primary btn-sm" id="bkLinkBtn">${icon('folder', 15)} ${state.linked ? 'Change Folder' : 'Link Backup Folder'}</button>` : ''}
                    ${state.linked ? `<button type="button" class="btn btn-outline btn-sm" id="bkGrantBtn">${icon('unlock', 15)} Re-authorize</button>` : ''}
                    ${state.linked ? `<button type="button" class="btn btn-outline-danger btn-sm" id="bkUnlinkBtn">Unlink</button>` : ''}
                    <button type="button" class="btn btn-teal btn-sm" id="bkNowBtn">${icon('download', 15)} Backup Now</button>
                </div>
            </div>

            <div class="ms-card">
                <h4 class="section-title">${icon('upload', 16)} 1-Click Restore from JSON</h4>
                <p class="section-sub">Validates backup schema strictly before replacing local data. Restores all 8 stores including encrypted customer PII and KYC vault.</p>
                <div class="dropzone mt-3">
                    ${icon('database', 28)}
                    <p>Select a <code>medisolle_backup_*.json</code> file</p>
                    <label class="btn btn-primary btn-sm file-btn">
                        ${icon('upload', 15)} Choose Backup JSON
                        <input type="file" id="restoreFileInput" accept=".json,application/json" hidden />
                    </label>
                </div>
                <div id="restorePreview" class="mt-3"></div>
            </div>
        </div>
    `;

    container.querySelector('#bkAutoWrite').addEventListener('change', async (e) => {
        await saveShopSettings({ auto_backup_on_write: e.target.checked });
        toast(`Auto-backup on writes ${e.target.checked ? 'enabled' : 'disabled'}.`, 'info');
    });
    container.querySelector('#bkIncludeKyc').addEventListener('change', async (e) => {
        await saveShopSettings({ include_kyc_in_backup: e.target.checked });
    });
    container.querySelector('#bkLinkBtn')?.addEventListener('click', async () => {
        try {
            const h = await linkBackupFolder(user);
            toast(`Linked backup folder: ${h.name}`, 'success');
            if (onBackupUpdated) onBackupUpdated();
            renderBackupPanel(container, user, onBackupUpdated);
        } catch (err) {
            if (err?.name !== 'AbortError') toast(err.message || 'Could not link folder.', 'error');
        }
    });
    container.querySelector('#bkGrantBtn')?.addEventListener('click', async () => {
        const ok = await requestFolderPermission();
        toast(ok ? 'Write permission granted!' : 'Permission denied.', ok ? 'success' : 'warning');
    });
    container.querySelector('#bkUnlinkBtn')?.addEventListener('click', async () => {
        await unlinkBackupFolder(user);
        toast('Backup folder unlinked.', 'info');
        if (onBackupUpdated) onBackupUpdated();
        renderBackupPanel(container, user, onBackupUpdated);
    });
    container.querySelector('#bkNowBtn').addEventListener('click', async () => {
        const res = await performBackup({ reason: 'manual', allowDownloadFallback: true, user });
        toast(
            res.mode === 'folder'
                ? `Saved ${res.filename} to folder "${res.folderName}"!`
                : `Downloaded ${res.filename}!`,
            'success'
        );
        renderBackupPanel(container, user, onBackupUpdated);
    });

    container.querySelector('#restoreFileInput').addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const result = await parseAndValidateBackupFile(file);
        const box = container.querySelector('#restorePreview');
        if (!result.valid) {
            box.innerHTML = `<div class="inline-alert inline-alert-danger"><strong>Validation Failed:</strong> ${esc(result.errors.join(' '))}</div>`;
            e.target.value = '';
            return;
        }
        box.innerHTML = `
            <div class="inline-alert inline-alert-success">
                <strong>Valid Backup Verified</strong> ${result.exportedAt ? `(${formatDateTime(result.exportedAt)})` : ''}<br/>
                Users: ${result.counts.users} · Categories: ${result.counts.categories} · Equipment: ${result.counts.equipment} · Customers: ${result.counts.customers} · Rentals: ${result.counts.rentals} · Logs: ${result.counts.maintenance_logs}
                <div class="mt-2"><button type="button" class="btn btn-danger btn-sm" id="confirmRestoreBtn">Replace Local Data &amp; Restore</button></div>
            </div>
        `;
        box.querySelector('#confirmRestoreBtn').addEventListener('click', async () => {
            const ok = await confirmDialog({
                title: 'Replace All Local Data?',
                message: 'This will overwrite the current IndexedDB contents with the selected snapshot. Consider taking a backup first.',
                confirmText: 'Overwrite & Restore',
                variant: 'danger'
            });
            if (!ok) return;
            await executeRestore(result, user);
            toast('Database restored! Reloading workspace…', 'success');
            setTimeout(() => location.reload(), 600);
        });
        e.target.value = '';
    });
}

/** Shared Excel Paper-Register Importer UI (inline tab + modal launcher) */
function renderImporterInline(container, user, onDone = null) {
    container.innerHTML = `
        <div class="ms-card">
            <div class="card-header-row">
                <div>
                    <h4 class="section-title">${icon('fileSpreadsheet', 16)} Paper-Register Bulk Importer (SheetJS)</h4>
                    <p class="section-sub">Upload <code>.xlsx</code>, <code>.xls</code>, or <code>.csv</code> with columns: <code>Customer_Name</code>, <code>Phone</code>, <code>Item_Name</code>, <code>Serial_No</code>, <code>Start_Date</code>, <code>Due_Date</code>, <code>Deposit_Paid</code>, <code>Rate</code>. Enforces valid 10-digit Indian mobile numbers &amp; unique serials.</p>
                </div>
                <button type="button" class="btn btn-outline btn-sm" id="dlTemplateBtn">${icon('download', 15)} Blank Template (.xlsx)</button>
            </div>

            <div class="dropzone mt-3">
                ${icon('fileSpreadsheet', 32)}
                <p>Drop your Excel or CSV paper-register file here, or browse</p>
                <label class="btn btn-primary btn-sm file-btn">
                    ${icon('upload', 15)} Choose Excel / CSV File
                    <input type="file" id="impFileInput" accept=".xlsx,.xls,.csv" hidden />
                </label>
            </div>

            <div id="impPreviewArea" class="mt-4"></div>
        </div>
    `;

    container.querySelector('#dlTemplateBtn').addEventListener('click', () => {
        try { downloadImportTemplate(); toast('Sample template downloaded.', 'success'); }
        catch (err) { toast(err.message, 'error'); }
    });

    container.querySelector('#impFileInput').addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const area = container.querySelector('#impPreviewArea');
        area.innerHTML = `<p class="muted">Validating rows…</p>`;
        try {
            const parsed = await parseAndValidateRegister(file);
            if (parsed.total === 0) {
                area.innerHTML = `<div class="inline-alert inline-alert-warning">No data rows found in sheet "${esc(parsed.sheetName)}".</div>`;
                return;
            }
            area.innerHTML = `
                <div class="kpi-grid kpi-grid-3 mb-3">
                    <div class="kpi-card kpi-blue"><div class="kpi-label">Rows Parsed</div><div class="kpi-value tabular">${parsed.total}</div></div>
                    <div class="kpi-card kpi-green"><div class="kpi-label">Valid &amp; Ready</div><div class="kpi-value tabular">${parsed.validRows.length}</div></div>
                    <div class="kpi-card kpi-red"><div class="kpi-label">Invalid / Skipped</div><div class="kpi-value tabular">${parsed.invalidRows.length}</div></div>
                </div>
                <div class="table-wrap">
                    <table class="ms-table">
                        <thead><tr><th>Row</th><th>Status</th><th>Customer / Phone</th><th>Item / Serial</th><th>Start → Due</th><th class="text-right">Rate / Dep</th><th>Validation</th></tr></thead>
                        <tbody>
                            ${parsed.rows.slice(0, 100).map(r => `
                                <tr class="${r.valid ? '' : 'row-invalid'}">
                                    <td class="tabular">${r.rowNum}</td>
                                    <td>${r.valid ? '<span class="badge badge-available">Valid</span>' : '<span class="badge badge-overdue">Invalid</span>'}</td>
                                    <td><strong>${esc(r.data.customer_name || '—')}</strong><div class="muted text-xs">${esc(r.data.phone || '—')}</div></td>
                                    <td>${esc(r.data.item_name || '—')}<div class="muted text-xs mono">${esc(r.data.serial_no || '—')}</div></td>
                                    <td class="tabular text-xs">${r.data.start_date || '—'} → ${r.data.due_date || '—'}</td>
                                    <td class="text-right tabular text-xs">₹${r.data.rate} / ₹${r.data.deposit_paid}</td>
                                    <td class="text-xs ${r.valid ? 'text-success' : 'text-danger'}">${r.valid ? 'OK' : esc(r.errors.join('; '))}</td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                </div>
                ${parsed.validRows.length > 0 ? `
                    <div class="text-right mt-3">
                        <button type="button" class="btn btn-primary" id="commitImpBtn">
                            ${icon('checkCircle', 16)} Commit ${parsed.validRows.length} Valid Row${parsed.validRows.length === 1 ? '' : 's'} to IndexedDB
                        </button>
                    </div>
                ` : ''}
            `;

            area.querySelector('#commitImpBtn')?.addEventListener('click', async () => {
                const btn = area.querySelector('#commitImpBtn');
                btn.disabled = true;
                btn.textContent = 'Encrypting & importing…';
                try {
                    const stats = await commitRegisterImport(parsed.validRows, user);
                    toast(`Imported ${stats.importedRentals} rentals, ${stats.importedEquipment} assets, ${stats.importedCustomers} new customers!`, 'success', 5500);
                    area.innerHTML = `
                        <div class="inline-alert inline-alert-success">
                            <strong>Import Complete!</strong> Added ${stats.importedCustomers} customer(s), ${stats.importedCategories} category(ies), ${stats.importedEquipment} equipment asset(s), and ${stats.importedRentals} rental contract(s). All customer phone numbers &amp; addresses were AES-256 encrypted.
                        </div>
                    `;
                    if (onDone) onDone();
                } catch (err) {
                    toast('Import failed: ' + err.message, 'error');
                    btn.disabled = false;
                }
            });
        } catch (err) {
            area.innerHTML = `<div class="inline-alert inline-alert-danger">Error parsing file: ${esc(err.message)}</div>`;
        }
        e.target.value = '';
    });
}

export function openExcelImporterModal({ user, onImported }) {
    const modal = openModal({
        title: 'Import Paper Register (Excel / CSV)',
        subtitle: 'Bulk-migrate historical records directly into encrypted IndexedDB with zero cloud upload.',
        size: 'xl',
        body: '<div id="impModalMount"></div>',
        footer: '<button type="button" class="btn btn-outline" data-dismiss-modal>Close</button>'
    });
    renderImporterInline(modal.el.querySelector('#impModalMount'), user, () => {
        if (onImported) onImported();
    });
}

async function renderSecurityPanel(container, user) {
    const vault = await getSetting('vault_config', null);
    const unlocked = isVaultUnlocked();

    container.innerHTML = `
        <div class="split-grid">
            <div class="ms-card">
                <h4 class="section-title">${icon('lock', 16)} AES-256 Vault Passphrase</h4>
                <p class="section-sub">Current vault mode: <strong>${vault?.mode === 'passphrase' ? 'Custom Passphrase Required on Login' : 'Local Seamless Key (Shop PC Mode)'}</strong> · Status: ${unlocked ? '<span class="text-success">Unlocked</span>' : '<span class="text-danger">Locked</span>'}</p>
                <form id="vaultPassForm" class="mt-3">
                    ${vault?.mode === 'passphrase' ? `
                        <div class="form-group">
                            <label class="form-label">Current Vault Passphrase *</label>
                            <input type="password" id="vpCurrent" class="form-control" required />
                        </div>
                    ` : ''}
                    <div class="form-group">
                        <label class="form-label">New Vault Passphrase (leave blank to switch back to Local Seamless Mode)</label>
                        <input type="password" id="vpNew" class="form-control" placeholder="Min 6 chars for passphrase lock" />
                    </div>
                    <button type="submit" class="btn btn-primary btn-sm">${icon('key', 15)} Update Vault Mode</button>
                </form>
                <p class="muted text-xs mt-3">Note: Re-wrapping updates how the AES-256 data key is protected without having to re-enter customers. If you set a custom passphrase and forget it, encrypted customer PII cannot be recovered — keep a safe copy offline.</p>
            </div>

            <div class="ms-card danger-card">
                <h4 class="section-title text-danger">${icon('alertTriangle', 16)} Danger Zone — Reset Database</h4>
                <p class="section-sub">Permanently erases ALL 8 IndexedDB stores (users, categories, equipment, customers, KYC vault, rentals, maintenance logs, audit logs, settings) and returns to the First-Time Setup Wizard.</p>
                <button type="button" class="btn btn-danger btn-sm mt-3" id="wipeDbBtn">${icon('trash', 15)} Erase All Local Data</button>
            </div>
        </div>
    `;

    container.querySelector('#vaultPassForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        if (vault?.mode === 'passphrase') {
            const cur = container.querySelector('#vpCurrent').value;
            if (!unlockVaultWithPassphrase(vault, cur)) {
                toast('Current passphrase is incorrect.', 'error');
                return;
            }
        }
        const nextPass = container.querySelector('#vpNew').value.trim();
        if (nextPass && nextPass.length < 6) {
            toast('Passphrase must be at least 6 characters (or blank to disable).', 'error');
            return;
        }
        const updated = rewrapVaultConfig(vault, nextPass);
        await setSetting('vault_config', updated);
        await logAudit({ user, action: 'Update Vault Mode', entityType: 'security', details: `Mode changed to ${updated.mode}` });
        toast(`Vault updated to ${updated.mode === 'passphrase' ? 'Passphrase Lock' : 'Local Seamless'} mode.`, 'success');
        renderSecurityPanel(container, user);
    });

    container.querySelector('#wipeDbBtn').addEventListener('click', async () => {
        const ok1 = await confirmDialog({
            title: 'Erase ALL Local Data?',
            message: 'All equipment, customers, KYC attachments, rentals, and audit logs will be permanently deleted from this browser. Download a backup JSON first!',
            confirmText: 'Continue',
            variant: 'danger'
        });
        if (!ok1) return;
        const ok2 = await confirmDialog({
            title: 'Final Confirmation',
            message: 'Are you absolutely sure? This action cannot be undone unless you have a JSON backup file.',
            confirmText: 'Yes, Wipe Everything',
            variant: 'danger'
        });
        if (!ok2) return;
        await wipeAllData();
        sessionStorage.clear();
        toast('All local data erased. Reloading setup wizard…', 'info');
        setTimeout(() => location.reload(), 600);
    });
}

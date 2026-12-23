/**
 * BME Maintenance, Post-Return Sanitization Checklist & Field Logistics
 * - Assets returned from rentals stay locked in 'Maintenance' until ALL mandatory
 *   sanitization checklist items are checked and signed off.
 * - Repair / preventive / calibration log creation (costs visible to Admin only).
 * - Field Logistics panel with 1-click Google Maps directions & WhatsApp dispatch links.
 */

import {
    addRecord,
    getAll,
    getAllCustomersDecrypted,
    logAudit,
    notifyCriticalWrite,
    putRecord
} from '../db/indexeddb.js';
import { SANITIZATION_CHECKLIST_ITEMS } from '../utils/config.js';
import {
    buildMapsURL,
    buildWhatsAppURL,
    esc,
    formatDate,
    formatDateTime,
    formatINR,
    generateMaintenanceLogId,
    normalizeIndianPhone
} from '../utils/formatters.js';
import { icon } from '../utils/icons.js';
import { emptyState, openModal, statusBadge, toast } from '../utils/ui.js';
import { hasPermission } from './auth.js';

let activeTab = 'sanitization';

export async function renderMaintenance(container, { user, reload }) {
    const canSeeCost = hasPermission(user, 'maintenance:log_cost');
    const [logs, equipment, rentals, customers] = await Promise.all([
        getAll('maintenance_logs'),
        getAll('equipment'),
        getAll('rentals'),
        getAllCustomersDecrypted(false)
    ]);

    const sortedLogs = [...logs].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    const pendingSanit = sortedLogs.filter(m => m.status === 'Pending');
    const completedLogs = sortedLogs.filter(m => m.status === 'Completed');
    const activeDeliveries = rentals.filter(r => r.status === 'Active');
    const custMap = new Map(customers.map(c => [c.customer_id, c]));

    container.innerHTML = `
        <div class="page-head">
            <div>
                <h2 class="page-title">BME Maintenance &amp; Field Logistics</h2>
                <p class="page-subtitle">Post-return sanitization sign-offs, repair logs, and 1-click Google Maps delivery navigation</p>
            </div>
            <div class="page-actions">
                <button type="button" class="btn btn-primary btn-sm" id="logMaintBtn">${icon('plus', 16)} Log Service / Repair</button>
            </div>
        </div>

        <div class="tabs-bar">
            <button type="button" class="tab-btn ${activeTab === 'sanitization' ? 'active' : ''}" data-mtab="sanitization">
                ${icon('clipboardCheck', 15)} Pending Queue <span class="tab-count ${pendingSanit.length > 0 ? 'tab-count-warning' : ''}">${pendingSanit.length}</span>
            </button>
            <button type="button" class="tab-btn ${activeTab === 'history' ? 'active' : ''}" data-mtab="history">
                ${icon('history', 15)} Completed Logs <span class="tab-count">${completedLogs.length}</span>
            </button>
            <button type="button" class="tab-btn ${activeTab === 'logistics' ? 'active' : ''}" data-mtab="logistics">
                ${icon('truck', 15)} Field Logistics <span class="tab-count">${activeDeliveries.length}</span>
            </button>
        </div>

        <div id="maintBody"></div>
    `;

    container.querySelectorAll('[data-mtab]').forEach(btn => {
        btn.addEventListener('click', () => {
            activeTab = btn.dataset.mtab;
            renderMaintenance(container, { user, reload });
        });
    });

    container.querySelector('#logMaintBtn').addEventListener('click', () =>
        openLogMaintenanceModal(equipment, { user, canSeeCost, onSaved: reload })
    );

    const body = container.querySelector('#maintBody');

    if (activeTab === 'sanitization') {
        if (pendingSanit.length === 0) {
            body.innerHTML = `<div class="ms-card">${emptyState('checkCircle', 'All Equipment Sanitized & Ready', 'Returned assets automatically appear here and stay locked in Maintenance until their checklist is signed off.')}</div>`;
        } else {
            body.innerHTML = `
                <div class="sanit-grid">
                    ${pendingSanit.map(m => {
                        const checkedCount = SANITIZATION_CHECKLIST_ITEMS.filter(ci => m.checklist?.[ci.key]).length;
                        return `
                            <div class="ms-card sanit-card">
                                <div class="card-header-row">
                                    <div>
                                        <span class="mono text-xs muted">${esc(m.log_id)} · ${esc(m.equipment_id)}</span>
                                        <h4 class="section-title">${esc(m.equipment_name)}</h4>
                                        <div class="muted text-xs">S/N: ${esc(m.serial_number || '—')} · ${esc(m.type)}${m.rental_id ? ' · From ' + esc(m.rental_id) : ''}</div>
                                    </div>
                                    ${statusBadge(m.status)}
                                </div>
                                <div class="sanit-meta">
                                    <span>Condition: <strong>${esc(m.return_condition || 'Inspect')}</strong></span>
                                    <span>Checklist: <strong>${checkedCount} / ${SANITIZATION_CHECKLIST_ITEMS.length}</strong></span>
                                </div>
                                <div class="progress-bar mt-2"><div class="progress-fill" style="width:${(checkedCount / SANITIZATION_CHECKLIST_ITEMS.length) * 100}%"></div></div>
                                <p class="muted text-xs mt-2">${esc(m.notes || '')}</p>
                                <button type="button" class="btn btn-teal btn-sm w-full mt-3" data-sign="${m.id}">
                                    ${icon('clipboardCheck', 15)} Open Sanitization Checklist &amp; Sign Off
                                </button>
                            </div>
                        `;
                    }).join('')}
                </div>
            `;
            body.querySelectorAll('[data-sign]').forEach(btn => {
                btn.addEventListener('click', () => {
                    const log = pendingSanit.find(x => x.id === Number(btn.dataset.sign));
                    if (log) openSanitizationModal(log, { user, canSeeCost, onDone: reload });
                });
            });
        }
    } else if (activeTab === 'history') {
        body.innerHTML = `<div class="ms-card">
            ${completedLogs.length === 0 ? emptyState('history', 'No completed service records yet', 'Completed sanitization sign-offs and repair logs will appear here.') : `
                <div class="table-wrap">
                    <table class="ms-table">
                        <thead>
                            <tr>
                                <th>Log ID</th>
                                <th>Equipment</th>
                                <th>Type</th>
                                <th>Signed Off By</th>
                                <th>Date</th>
                                ${canSeeCost ? '<th class="text-right">Cost</th>' : ''}
                                <th>Notes</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${completedLogs.map(m => `
                                <tr>
                                    <td class="mono text-xs"><strong>${esc(m.log_id)}</strong></td>
                                    <td><strong>${esc(m.equipment_name || m.equipment_id)}</strong><div class="muted text-xs">${esc(m.serial_number || '')}</div></td>
                                    <td>${statusBadge(m.type)}</td>
                                    <td>${esc(m.signed_off_by || m.logged_by || '—')}</td>
                                    <td class="tabular text-xs">${formatDateTime(m.signed_off_at || m.updated_at || m.created_at)}</td>
                                    ${canSeeCost ? `<td class="text-right tabular">${formatINR(m.cost || 0)}</td>` : ''}
                                    <td class="text-xs muted">${esc(m.notes || '—')}</td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                </div>
            `}
        </div>`;
    } else {
        // Field Logistics Panel
        body.innerHTML = `<div class="ms-card">
            <div class="card-header-row">
                <div>
                    <h4 class="section-title">${icon('truck', 16)} Active Field Deployments &amp; Pickups</h4>
                    <p class="section-sub">1-click Google Maps navigation using customer delivery addresses (zero paid Maps API cost)</p>
                </div>
            </div>
            ${activeDeliveries.length === 0 ? emptyState('truck', 'No active field locations', 'Create a rental to see customer delivery & pickup destinations here.') : `
                <div class="table-wrap">
                    <table class="ms-table">
                        <thead>
                            <tr>
                                <th>Rental / Equipment</th>
                                <th>Customer</th>
                                <th>Delivery Address</th>
                                <th>Due Date</th>
                                <th class="text-right">Navigate / Contact</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${activeDeliveries.map(r => {
                                const cust = custMap.get(r.customer_id);
                                const addr = cust ? [cust.address, cust.city, cust.state, cust.pincode].filter(Boolean).join(', ') : '';
                                const phone = cust?.phone || '';
                                const items = (r.rental_items || []).map(i => i.equipment_name).join(', ');
                                return `
                                    <tr>
                                        <td><strong class="mono">${esc(r.rental_id)}</strong><div class="text-xs muted">${esc(items)}</div></td>
                                        <td><strong>${esc(r.customer_name)}</strong><div class="muted text-xs tabular">${phone ? '+91 ' + esc(phone) : '—'}</div></td>
                                        <td class="text-xs">${esc(addr || 'No address saved')}</td>
                                        <td class="tabular text-xs">${formatDate(r.end_date)}</td>
                                        <td class="text-right">
                                            <div class="action-group">
                                                ${addr ? `<a href="${buildMapsURL(addr)}" target="_blank" rel="noopener" class="btn btn-primary btn-xs">${icon('mapPin', 13)} Maps</a>` : ''}
                                                ${phone ? `<a href="${buildWhatsAppURL(phone, `Hello ${r.customer_name}, our Medisolle field team (+91 9820141131) is coordinating service/pickup for ${r.rental_id}.`)}" target="_blank" rel="noopener" class="icon-btn" title="WhatsApp">${icon('whatsapp', 14)}</a>` : ''}
                                                ${phone ? `<a href="tel:+91${esc(normalizeIndianPhone(phone))}" class="icon-btn" title="Call">${icon('phone', 14)}</a>` : ''}
                                            </div>
                                        </td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>
                </div>
            `}
        </div>`;
    }
}

function openSanitizationModal(log, { user, canSeeCost, onDone }) {
    const isSanitization = log.type === 'Sanitization';
    const modal = openModal({
        title: `${log.type} Checklist — ${log.equipment_id}`,
        subtitle: `${log.equipment_name} (S/N: ${log.serial_number || '—'})`,
        size: 'md',
        body: `
            <p class="muted text-sm mb-3">
                ${isSanitization
                    ? 'All mandatory sanitization & safety checks must be verified and signed off before this equipment returns to <strong>Available</strong>.'
                    : 'Verify service completion before releasing this equipment back to Available.'}
            </p>
            <div class="checklist-box">
                ${SANITIZATION_CHECKLIST_ITEMS.map(ci => `
                    <label class="checkbox-row checklist-row">
                        <input type="checkbox" data-chk="${ci.key}" ${log.checklist?.[ci.key] ? 'checked' : ''} />
                        <span>${esc(ci.label)}</span>
                    </label>
                `).join('')}
            </div>

            <div class="form-grid-2 mt-3">
                <div class="form-group">
                    <label class="form-label">Technician Sign-Off Name *</label>
                    <input type="text" id="sanTech" class="form-control" value="${esc(user.full_name)}" required />
                </div>
                ${canSeeCost ? `
                    <div class="form-group">
                        <label class="form-label">Service / Consumables Cost (₹)</label>
                        <input type="number" id="sanCost" class="form-control tabular" min="0" step="0.01" value="${log.cost || 0}" />
                    </div>
                ` : ''}
            </div>
            <div class="form-group">
                <label class="form-label">Inspection / Repair Notes</label>
                <textarea id="sanNotes" class="form-control" rows="2">${esc(log.notes || '')}</textarea>
            </div>
            <div id="sanErr" class="inline-alert inline-alert-danger hidden"></div>
        `,
        footer: `
            <button type="button" class="btn btn-outline" id="sanSaveDraft">Save Progress</button>
            <button type="button" class="btn btn-teal" id="sanCompleteBtn">${icon('checkCircle', 16)} Sign Off &amp; Release to Available</button>
        `
    });

    const readState = () => {
        const checklist = {};
        modal.el.querySelectorAll('[data-chk]').forEach(cb => {
            checklist[cb.dataset.chk] = cb.checked;
        });
        return {
            checklist,
            tech: modal.el.querySelector('#sanTech').value.trim(),
            cost: canSeeCost ? (Math.max(0, parseFloat(modal.el.querySelector('#sanCost')?.value) || 0)) : (log.cost || 0),
            notes: modal.el.querySelector('#sanNotes').value.trim()
        };
    };

    modal.el.querySelector('#sanSaveDraft').addEventListener('click', async () => {
        const st = readState();
        await putRecord('maintenance_logs', { ...log, checklist: st.checklist, cost: st.cost, notes: st.notes, updated_at: new Date().toISOString() });
        toast('Checklist progress saved.', 'info');
        modal.close();
        onDone();
    });

    modal.el.querySelector('#sanCompleteBtn').addEventListener('click', async () => {
        const err = modal.el.querySelector('#sanErr');
        err.classList.add('hidden');
        const st = readState();

        const allChecked = SANITIZATION_CHECKLIST_ITEMS.every(ci => st.checklist[ci.key]);
        if (!allChecked) {
            err.textContent = 'Every sanitization checklist item must be verified and checked before releasing equipment to Available.';
            err.classList.remove('hidden'); return;
        }
        if (!st.tech) {
            err.textContent = 'Technician sign-off name is required.';
            err.classList.remove('hidden'); return;
        }

        const now = new Date().toISOString();
        await putRecord('maintenance_logs', {
            ...log,
            checklist: st.checklist,
            cost: st.cost,
            notes: st.notes,
            status: 'Completed',
            signed_off_by: st.tech,
            signed_off_at: now,
            updated_at: now
        });

        // Release equipment only if no other pending maintenance logs exist for it
        const allLogs = await getAll('maintenance_logs');
        const otherPending = allLogs.some(m => m.equipment_id === log.equipment_id && m.id !== log.id && m.status === 'Pending');
        if (!otherPending) {
            const allEq = await getAll('equipment');
            const eq = allEq.find(e => e.equipment_id === log.equipment_id);
            if (eq && eq.status === 'Maintenance') {
                eq.status = 'Available';
                eq.last_sanitized_at = now;
                eq.updated_at = now;
                await putRecord('equipment', eq);
            }
        }

        await logAudit({
            user,
            action: 'Sanitization Sign-Off',
            entityType: 'maintenance',
            entityId: log.equipment_id,
            details: `Signed off by ${st.tech}. ${otherPending ? 'Other open tasks remain.' : 'Status set to Available.'}`
        });
        notifyCriticalWrite('sanitization_signed');
        modal.close();
        toast(otherPending ? 'Checklist completed (other open tasks remain).' : `${log.equipment_id} sanitized & released to Available!`, 'success');
        onDone();
    });
}

function openLogMaintenanceModal(equipment, { user, canSeeCost, onSaved }) {
    const modal = openModal({
        title: 'Log Service / Repair / Calibration',
        size: 'md',
        body: `
            <div class="form-group">
                <label class="form-label">Select Equipment *</label>
                <select id="mEq" class="form-control" required>
                    <option value="">Choose asset...</option>
                    ${equipment.map(e => `<option value="${esc(e.equipment_id)}">${esc(e.equipment_name)} (${esc(e.serial_number)}) — ${e.status}</option>`).join('')}
                </select>
            </div>
            <div class="form-grid-2">
                <div class="form-group">
                    <label class="form-label">Service Type</label>
                    <select id="mType" class="form-control">
                        <option value="Repair">Corrective Repair</option>
                        <option value="Preventive">Preventive Service</option>
                        <option value="Calibration">Calibration</option>
                        <option value="Sanitization">Sanitization</option>
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">Status</label>
                    <select id="mStatus" class="form-control">
                        <option value="Pending">Pending (Hold in Maintenance)</option>
                        <option value="Completed">Completed Immediately</option>
                    </select>
                </div>
            </div>
            ${canSeeCost ? `
                <div class="form-group">
                    <label class="form-label">Service / Parts Cost (₹) <span class="badge badge-admin">Admin</span></label>
                    <input type="number" id="mCost" class="form-control tabular" min="0" step="0.01" value="0" />
                </div>
            ` : ''}
            <div class="form-group">
                <label class="form-label">Description / Parts Replaced *</label>
                <textarea id="mNotes" class="form-control" rows="3" placeholder="Describe issue, work done, or replaced parts..."></textarea>
            </div>
            <div id="mErr" class="inline-alert inline-alert-danger hidden"></div>
        `,
        footer: `
            <button type="button" class="btn btn-outline" data-dismiss-modal>Cancel</button>
            <button type="button" class="btn btn-primary" id="saveMaintBtn">Save Log</button>
        `
    });

    modal.el.querySelector('#saveMaintBtn').addEventListener('click', async () => {
        const err = modal.el.querySelector('#mErr');
        err.classList.add('hidden');
        const eqId = modal.el.querySelector('#mEq').value;
        const notes = modal.el.querySelector('#mNotes').value.trim();
        if (!eqId) { err.textContent = 'Select an equipment item.'; err.classList.remove('hidden'); return; }
        if (!notes) { err.textContent = 'Enter service/repair notes.'; err.classList.remove('hidden'); return; }

        const eq = equipment.find(e => e.equipment_id === eqId);
        const type = modal.el.querySelector('#mType').value;
        const status = modal.el.querySelector('#mStatus').value;
        const cost = canSeeCost ? (Math.max(0, parseFloat(modal.el.querySelector('#mCost')?.value) || 0)) : 0;
        const now = new Date().toISOString();

        const logs = await getAll('maintenance_logs');
        const logIds = new Set(logs.map(m => m.log_id));
        const checklist = {};
        SANITIZATION_CHECKLIST_ITEMS.forEach(ci => { checklist[ci.key] = status === 'Completed'; });

        await addRecord('maintenance_logs', {
            log_id: generateMaintenanceLogId(logIds),
            equipment_db_id: eq.id,
            equipment_id: eq.equipment_id,
            equipment_name: eq.equipment_name,
            serial_number: eq.serial_number,
            category: eq.category,
            rental_id: null,
            type,
            status,
            return_condition: 'Logged manually',
            checklist,
            cost,
            notes,
            logged_by: user.username,
            signed_off_by: status === 'Completed' ? user.full_name : null,
            signed_off_at: status === 'Completed' ? now : null,
            created_at: now,
            updated_at: now
        });

        if (status === 'Pending' && eq.status === 'Available') {
            eq.status = 'Maintenance';
            eq.updated_at = now;
            await putRecord('equipment', eq);
        }

        await logAudit({ user, action: `Maintenance Log (${type})`, entityType: 'maintenance', entityId: eq.equipment_id, details: `${status}: ${notes}` });
        notifyCriticalWrite('maintenance_logged');
        modal.close();
        toast('Maintenance log saved.', 'success');
        onSaved();
    });
}

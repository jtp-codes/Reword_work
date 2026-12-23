/**
 * Equipment Fleet & Dynamic Category Manager
 * - Full CRUD (Admin only for create/edit/delete/base pricing/categories)
 * - Staff sees live availability only (acquisition cost & profit strictly hidden from UI)
 * - Branded downloadable PNG QR label generator (qrcode-generator)
 * - Mobile/Desktop Camera QR Scanner (html5-qrcode) + manual lookup fallback
 * - Safety guards: prevents deleting rented equipment or categories in use;
 *   prevents bypassing mandatory BME sanitization checklist.
 */

import {
    addRecord,
    deleteRecord,
    getAll,
    getByKey,
    logAudit,
    notifyCriticalWrite,
    putRecord
} from '../db/indexeddb.js';
import { EQUIPMENT_STATUSES, HSN_SAC_OPTIONS } from '../utils/config.js';
import { esc, formatDate, formatINR, generateEquipmentId } from '../utils/formatters.js';
import { icon } from '../utils/icons.js';
import { renderQRToCanvas } from '../utils/pdf.js';
import { confirmDialog, debounce, emptyState, openModal, statusBadge, toast } from '../utils/ui.js';
import { hasPermission } from './auth.js';

let currentTab = 'equipment';

export async function renderEquipment(container, { user, navigate, actions }) {
    const canCreate = hasPermission(user, 'equipment:create');
    const canEdit = hasPermission(user, 'equipment:edit');
    const canDelete = hasPermission(user, 'equipment:delete');
    const canViewCost = hasPermission(user, 'equipment:view_cost');
    const canManageCats = hasPermission(user, 'categories:manage');

    const [equipment, categories, rentals, maintLogs] = await Promise.all([
        getAll('equipment'),
        getAll('categories'),
        getAll('rentals'),
        getAll('maintenance_logs')
    ]);

    const revByEq = {};
    rentals.forEach(r => {
        (r.rental_items || []).forEach(it => {
            if (!it.is_addon && it.equipment_id) {
                revByEq[it.equipment_id] = (revByEq[it.equipment_id] || 0) + (Number(it.subtotal) || 0);
            }
        });
    });

    const pendingSanitEqIds = new Set(
        maintLogs.filter(m => m.type === 'Sanitization' && m.status === 'Pending').map(m => m.equipment_id)
    );

    if (!canManageCats && currentTab === 'categories') currentTab = 'equipment';

    container.innerHTML = `
        <div class="page-head">
            <div>
                <h2 class="page-title">Equipment &amp; Categories</h2>
                <p class="page-subtitle">${canViewCost ? 'Manage fleet assets, acquisition costs, reference rates, and QR asset labels' : 'Live equipment availability, serial numbers, and QR lookup (costs restricted to Admin)'}</p>
            </div>
            <div class="page-actions">
                <button type="button" class="btn btn-outline btn-sm" id="eqScanBtn">${icon('scan', 16)} Scan QR</button>
                ${canManageCats && currentTab === 'categories'
                    ? `<button type="button" class="btn btn-primary btn-sm" id="eqAddCatBtn">${icon('plus', 16)} Add Category</button>`
                    : (canCreate ? `<button type="button" class="btn btn-primary btn-sm" id="eqAddBtn">${icon('plus', 16)} Add Equipment</button>` : '')
                }
            </div>
        </div>

        <div class="tabs-bar">
            <button type="button" class="tab-btn ${currentTab === 'equipment' ? 'active' : ''}" data-tab="equipment">
                ${icon('equipment', 15)} Equipment Fleet <span class="tab-count">${equipment.length}</span>
            </button>
            ${canManageCats ? `
                <button type="button" class="tab-btn ${currentTab === 'categories' ? 'active' : ''}" data-tab="categories">
                    ${icon('tag', 15)} Dynamic Categories <span class="tab-count">${categories.length}</span>
                </button>
            ` : ''}
        </div>

        <div id="eqTabContent"></div>
    `;

    container.querySelectorAll('[data-tab]').forEach(btn => {
        btn.addEventListener('click', () => {
            currentTab = btn.dataset.tab;
            renderEquipment(container, { user, navigate, actions });
        });
    });

    container.querySelector('#eqScanBtn')?.addEventListener('click', () => openQRScanner({ user, navigate, actions }));
    container.querySelector('#eqAddBtn')?.addEventListener('click', () =>
        openEquipmentModal(null, { user, onSaved: () => renderEquipment(container, { user, navigate, actions }) })
    );
    container.querySelector('#eqAddCatBtn')?.addEventListener('click', () =>
        openCategoryModal(null, { user, onSaved: () => renderEquipment(container, { user, navigate, actions }) })
    );

    const content = container.querySelector('#eqTabContent');

    if (currentTab === 'categories' && canManageCats) {
        renderCategoriesTab(content, categories, equipment, { user, reload: () => renderEquipment(container, { user, navigate, actions }) });
    } else {
        renderEquipmentTab(content, equipment, categories, revByEq, pendingSanitEqIds, {
            user,
            canEdit,
            canDelete,
            canViewCost,
            canCreate,
            navigate,
            actions,
            reload: () => renderEquipment(container, { user, navigate, actions })
        });
    }
}

function renderEquipmentTab(content, equipment, categories, revByEq, pendingSanitEqIds, ctx) {
    const { user, canEdit, canDelete, canViewCost, canCreate, reload } = ctx;

    content.innerHTML = `
        <div class="ms-card">
            <div class="filter-bar">
                <div class="search-box">
                    ${icon('search', 16)}
                    <input type="text" id="eqSearchInput" class="form-control" placeholder="Search by name, serial no., asset ID, or manufacturer..." />
                </div>
                <select id="eqCatFilter" class="form-control filter-select">
                    <option value="">All Categories</option>
                    ${categories.map(c => `<option value="${esc(c.category_name)}">${esc(c.category_name)}</option>`).join('')}
                </select>
                <select id="eqStatusFilter" class="form-control filter-select">
                    <option value="">All Statuses</option>
                    ${EQUIPMENT_STATUSES.map(s => `<option value="${s}">${s}</option>`).join('')}
                </select>
            </div>
            <div id="eqTableWrap"></div>
        </div>
    `;

    const drawTable = () => {
        const q = (content.querySelector('#eqSearchInput').value || '').toLowerCase().trim();
        const cat = content.querySelector('#eqCatFilter').value;
        const status = content.querySelector('#eqStatusFilter').value;

        const filtered = equipment.filter(e => {
            if (cat && e.category !== cat) return false;
            if (status && e.status !== status) return false;
            if (q) {
                const hay = `${e.equipment_id} ${e.equipment_name} ${e.serial_number} ${e.manufacturer || ''} ${e.category}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });

        const wrap = content.querySelector('#eqTableWrap');
        if (filtered.length === 0) {
            wrap.innerHTML = emptyState(
                'equipment',
                equipment.length === 0 ? 'No equipment added yet' : 'No matching equipment',
                equipment.length === 0 ? 'Register your first medical device or import your paper register.' : 'Try clearing your search or status filters.',
                equipment.length === 0 && canCreate
                    ? `<button type="button" class="btn btn-primary btn-sm" id="emptyAddEq">${icon('plus', 15)} Add Equipment</button>`
                    : ''
            );
            wrap.querySelector('#emptyAddEq')?.addEventListener('click', () => openEquipmentModal(null, { user, onSaved: reload }));
            return;
        }

        wrap.innerHTML = `
            <div class="table-wrap">
                <table class="ms-table">
                    <thead>
                        <tr>
                            <th>Asset ID</th>
                            <th>Equipment / Serial</th>
                            <th>Category</th>
                            <th>Ref. Rates (D / W / M)</th>
                            ${canViewCost ? '<th class="text-right">Cost / Earned</th>' : ''}
                            <th>Status</th>
                            <th class="text-right">Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${filtered.map(item => {
                            const earned = revByEq[item.equipment_id] || 0;
                            const cost = Number(item.acquisition_cost) || 0;
                            const needsSanit = pendingSanitEqIds.has(item.equipment_id);
                            return `
                                <tr>
                                    <td><strong class="mono">${esc(item.equipment_id)}</strong><div class="muted text-xs">HSN/SAC ${esc(item.hsn_sac || '9018')}</div></td>
                                    <td>
                                        <strong>${esc(item.equipment_name)}</strong>
                                        <div class="muted text-xs">S/N: ${esc(item.serial_number)}${item.manufacturer ? ' · ' + esc(item.manufacturer) : ''}</div>
                                    </td>
                                    <td>${esc(item.category)}</td>
                                    <td class="tabular text-xs">
                                        <div>D: ${item.daily_rate ? formatINR(item.daily_rate, false) : '—'}</div>
                                        <div>W: ${item.weekly_rate ? formatINR(item.weekly_rate, false) : '—'} · M: ${item.monthly_rate ? formatINR(item.monthly_rate, false) : '—'}</div>
                                    </td>
                                    ${canViewCost ? `
                                        <td class="text-right tabular text-xs">
                                            <div>Cost: ${cost > 0 ? formatINR(cost, false) : '—'}</div>
                                            <div class="text-success">Rev: ${formatINR(earned, false)}</div>
                                        </td>
                                    ` : ''}
                                    <td>
                                        ${statusBadge(item.status)}
                                        ${needsSanit ? '<div class="text-xs text-warning mt-1">Sanitization pending</div>' : ''}
                                    </td>
                                    <td class="text-right">
                                        <div class="action-group">
                                            <button type="button" class="icon-btn" title="Generate QR Label" data-qr="${item.id}">${icon('qr', 15)}</button>
                                            ${canEdit ? `<button type="button" class="icon-btn" title="Edit Equipment" data-edit="${item.id}">${icon('edit', 15)}</button>` : ''}
                                            ${canDelete ? `<button type="button" class="icon-btn icon-btn-danger" title="Delete Equipment" data-del="${item.id}">${icon('trash', 15)}</button>` : ''}
                                        </div>
                                    </td>
                                </tr>
                            `;
                        }).join('')}
                    </tbody>
                </table>
            </div>
        `;

        wrap.querySelectorAll('[data-qr]').forEach(btn => {
            btn.addEventListener('click', () => {
                const eq = equipment.find(e => e.id === Number(btn.dataset.qr));
                if (eq) showEquipmentQRModal(eq);
            });
        });
        wrap.querySelectorAll('[data-edit]').forEach(btn => {
            btn.addEventListener('click', () => {
                const eq = equipment.find(e => e.id === Number(btn.dataset.edit));
                if (eq) openEquipmentModal(eq, { user, onSaved: reload });
            });
        });
        wrap.querySelectorAll('[data-del]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const eq = equipment.find(e => e.id === Number(btn.dataset.del));
                if (eq) await deleteEquipmentSafe(eq, user, reload);
            });
        });
    };

    content.querySelector('#eqSearchInput').addEventListener('input', debounce(drawTable, 120));
    content.querySelector('#eqCatFilter').addEventListener('change', drawTable);
    content.querySelector('#eqStatusFilter').addEventListener('change', drawTable);
    drawTable();
}

function renderCategoriesTab(content, categories, equipment, { user, reload }) {
    content.innerHTML = `
        <div class="ms-card">
            ${categories.length === 0 ? emptyState('tag', 'No categories yet', 'Create equipment categories to organize inventory and HSN/SAC defaults.') : `
                <div class="table-wrap">
                    <table class="ms-table">
                        <thead>
                            <tr>
                                <th>Category Name</th>
                                <th>Type</th>
                                <th>HSN / SAC</th>
                                <th>Default GST</th>
                                <th>Assets</th>
                                <th class="text-right">Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${categories.map(c => {
                                const count = equipment.filter(e => e.category === c.category_name).length;
                                return `
                                    <tr>
                                        <td><strong>${esc(c.category_name)}</strong></td>
                                        <td><span class="chip-muted">${esc(c.type || 'Rental Equipment')}</span></td>
                                        <td class="mono">${esc(c.hsn_sac || '9973')}</td>
                                        <td class="tabular">${c.default_gst_rate ?? 12}%</td>
                                        <td class="tabular">${count} unit${count === 1 ? '' : 's'}</td>
                                        <td class="text-right">
                                            <div class="action-group">
                                                <button type="button" class="icon-btn" title="Edit Category" data-cat-edit="${c.id}">${icon('edit', 15)}</button>
                                                <button type="button" class="icon-btn icon-btn-danger" title="Delete Category" data-cat-del="${c.id}">${icon('trash', 15)}</button>
                                            </div>
                                        </td>
                                    </tr>
                                `;
                            }).join('')}
                        </tbody>
                    </table>
                </div>
            `}
        </div>
    `;

    content.querySelectorAll('[data-cat-edit]').forEach(btn => {
        btn.addEventListener('click', () => {
            const cat = categories.find(c => c.id === Number(btn.dataset.catEdit));
            if (cat) openCategoryModal(cat, { user, onSaved: reload });
        });
    });

    content.querySelectorAll('[data-cat-del]').forEach(btn => {
        btn.addEventListener('click', async () => {
            const cat = categories.find(c => c.id === Number(btn.dataset.catDel));
            if (!cat) return;
            const inUse = equipment.some(e => e.category === cat.category_name);
            if (inUse) {
                toast(`Cannot delete "${cat.category_name}" — equipment items are assigned to it.`, 'error');
                return;
            }
            const ok = await confirmDialog({
                title: 'Delete Category?',
                message: `Delete category "${cat.category_name}"?`,
                confirmText: 'Delete',
                variant: 'danger'
            });
            if (!ok) return;
            await deleteRecord('categories', cat.id);
            await logAudit({ user, action: 'Delete Category', entityType: 'category', details: cat.category_name });
            notifyCriticalWrite('category_deleted');
            toast('Category deleted.', 'success');
            reload();
        });
    });
}

export async function openEquipmentModal(existing, { user, onSaved }) {
    const isEdit = Boolean(existing);
    if (!hasPermission(user, isEdit ? 'equipment:edit' : 'equipment:create')) {
        toast('Only Administrators can add or edit equipment master records.', 'error');
        return;
    }

    const categories = await getAll('categories');
    const maintLogs = isEdit ? await getAll('maintenance_logs') : [];
    const hasOpenSanit = isEdit && maintLogs.some(m => m.equipment_id === existing.equipment_id && m.type === 'Sanitization' && m.status === 'Pending');

    const modal = openModal({
        title: isEdit ? `Edit Equipment — ${existing.equipment_id}` : 'Add New Equipment',
        subtitle: 'Reference rates are optional defaults — actual rates can be set per contract at the Rental Desk.',
        size: 'lg',
        body: `
            <form id="eqForm">
                <div class="form-grid-2">
                    <div class="form-group">
                        <label class="form-label">Equipment Name *</label>
                        <input type="text" id="eqName" class="form-control" placeholder="e.g. Philips EverFlo Oxygen Concentrator 5L" value="${esc(existing?.equipment_name || '')}" required />
                    </div>
                    <div class="form-group">
                        <label class="form-label">Serial Number * (unique)</label>
                        <input type="text" id="eqSerial" class="form-control" placeholder="e.g. SN-OC5-001" value="${esc(existing?.serial_number || '')}" required />
                    </div>
                </div>
                <div class="form-grid-2">
                    <div class="form-group">
                        <label class="form-label">Category *</label>
                        <div class="input-with-btn">
                            <select id="eqCategory" class="form-control" required>
                                <option value="">Select Category</option>
                                ${categories.map(c => `<option value="${esc(c.category_name)}" data-hsn="${esc(c.hsn_sac || '9018')}" ${existing?.category === c.category_name ? 'selected' : ''}>${esc(c.category_name)}</option>`).join('')}
                            </select>
                            <button type="button" class="input-addon-btn" id="quickAddCatBtn" title="Quick Add Category">${icon('plus', 15)}</button>
                        </div>
                    </div>
                    <div class="form-group">
                        <label class="form-label">Manufacturer / Model</label>
                        <input type="text" id="eqManufacturer" class="form-control" placeholder="e.g. Philips / ResMed" value="${esc(existing?.manufacturer || '')}" />
                    </div>
                </div>
                <div class="form-grid-3">
                    <div class="form-group">
                        <label class="form-label">HSN / SAC Code</label>
                        <select id="eqHsn" class="form-control">
                            ${HSN_SAC_OPTIONS.map(h => `<option value="${h.code}" ${(existing?.hsn_sac || '9018') === h.code ? 'selected' : ''}>${esc(h.label)}</option>`).join('')}
                        </select>
                    </div>
                    <div class="form-group">
                        <label class="form-label">Purchase Date</label>
                        <input type="date" id="eqPurchaseDate" class="form-control" value="${esc(existing?.purchase_date || '')}" />
                    </div>
                    <div class="form-group">
                        <label class="form-label">Acquisition Cost (₹) <span class="badge badge-admin">Admin</span></label>
                        <input type="number" id="eqCost" class="form-control tabular" min="0" step="0.01" placeholder="For ROI tracking" value="${existing?.acquisition_cost ?? ''}" />
                    </div>
                </div>

                <div class="form-section-title">${icon('rupee', 14)} Optional Reference Rental Rates</div>
                <div class="form-grid-3">
                    <div class="form-group">
                        <label class="form-label">Daily Rate (₹)</label>
                        <input type="number" id="eqDaily" class="form-control tabular" min="0" step="0.01" value="${existing?.daily_rate || ''}" />
                    </div>
                    <div class="form-group">
                        <label class="form-label">Weekly Rate (₹)</label>
                        <input type="number" id="eqWeekly" class="form-control tabular" min="0" step="0.01" value="${existing?.weekly_rate || ''}" />
                    </div>
                    <div class="form-group">
                        <label class="form-label">Monthly Rate (₹)</label>
                        <input type="number" id="eqMonthly" class="form-control tabular" min="0" step="0.01" value="${existing?.monthly_rate || ''}" />
                    </div>
                </div>

                <div class="form-grid-2">
                    <div class="form-group">
                        <label class="form-label">Next Calibration / Service Due</label>
                        <input type="date" id="eqCalDue" class="form-control" value="${esc(existing?.calibration_due || '')}" />
                    </div>
                    ${isEdit ? `
                        <div class="form-group">
                            <label class="form-label">Status</label>
                            <select id="eqStatus" class="form-control" ${existing.status === 'Rented' ? 'disabled' : ''}>
                                ${EQUIPMENT_STATUSES.map(s => `<option value="${s}" ${existing.status === s ? 'selected' : ''}>${s}</option>`).join('')}
                            </select>
                            ${existing.status === 'Rented' ? '<small class="muted">Return this rental via Rental Desk to change status.</small>' : ''}
                            ${hasOpenSanit ? '<small class="text-warning">Complete BME sanitization checklist before setting Available.</small>' : ''}
                        </div>
                    ` : ''}
                </div>

                <div class="form-group">
                    <label class="form-label">Condition / Notes</label>
                    <textarea id="eqNotes" class="form-control" rows="2" placeholder="Accessories included, power rating, remarks...">${esc(existing?.condition_notes || '')}</textarea>
                </div>

                <div id="eqErr" class="inline-alert inline-alert-danger hidden"></div>
            </form>
        `,
        footer: `
            <button type="button" class="btn btn-outline" data-dismiss-modal>Cancel</button>
            <button type="button" class="btn btn-primary" id="saveEqBtn">${isEdit ? 'Save Changes' : 'Register Equipment'}</button>
        `
    });

    // Auto-pick HSN when category changes
    const catSelect = modal.el.querySelector('#eqCategory');
    catSelect.addEventListener('change', () => {
        const hsn = catSelect.selectedOptions[0]?.dataset.hsn;
        if (hsn) {
            const hsnSel = modal.el.querySelector('#eqHsn');
            if ([...hsnSel.options].some(o => o.value === hsn)) hsnSel.value = hsn;
        }
    });

    // Quick add category inside nested modal
    modal.el.querySelector('#quickAddCatBtn').addEventListener('click', () => {
        openCategoryModal(null, {
            user,
            onSaved: async (newCatName) => {
                const updatedCats = await getAll('categories');
                catSelect.innerHTML = `<option value="">Select Category</option>` +
                    updatedCats.map(c => `<option value="${esc(c.category_name)}" data-hsn="${esc(c.hsn_sac || '9018')}" ${c.category_name === newCatName ? 'selected' : ''}>${esc(c.category_name)}</option>`).join('');
            }
        });
    });

    modal.el.querySelector('#saveEqBtn').addEventListener('click', async () => {
        const err = modal.el.querySelector('#eqErr');
        err.classList.add('hidden');

        const name = modal.el.querySelector('#eqName').value.trim();
        const serial = modal.el.querySelector('#eqSerial').value.trim();
        const category = catSelect.value;
        if (!name || !serial || !category) {
            err.textContent = 'Equipment Name, Serial Number, and Category are required.';
            err.classList.remove('hidden'); return;
        }

        const allEq = await getAll('equipment');
        const dup = allEq.find(e => e.serial_number.toLowerCase() === serial.toLowerCase() && (!isEdit || e.id !== existing.id));
        if (dup) {
            err.textContent = `Serial number "${serial}" is already assigned to ${dup.equipment_name} (${dup.equipment_id}).`;
            err.classList.remove('hidden'); return;
        }

        let newStatus = isEdit ? (modal.el.querySelector('#eqStatus')?.value || existing.status) : 'Available';
        if (isEdit && existing.status === 'Rented') newStatus = 'Rented';
        if (hasOpenSanit && newStatus === 'Available') {
            err.textContent = 'This asset has a pending post-return Sanitization Checklist. Sign it off in BME Maintenance before marking Available.';
            err.classList.remove('hidden'); return;
        }

        const now = new Date().toISOString();
        const payload = {
            equipment_name: name,
            serial_number: serial,
            category,
            manufacturer: modal.el.querySelector('#eqManufacturer').value.trim(),
            hsn_sac: modal.el.querySelector('#eqHsn').value,
            purchase_date: modal.el.querySelector('#eqPurchaseDate').value || '',
            acquisition_cost: Math.max(0, parseFloat(modal.el.querySelector('#eqCost').value) || 0),
            daily_rate: Math.max(0, parseFloat(modal.el.querySelector('#eqDaily').value) || 0),
            weekly_rate: Math.max(0, parseFloat(modal.el.querySelector('#eqWeekly').value) || 0),
            monthly_rate: Math.max(0, parseFloat(modal.el.querySelector('#eqMonthly').value) || 0),
            calibration_due: modal.el.querySelector('#eqCalDue').value || '',
            condition_notes: modal.el.querySelector('#eqNotes').value.trim(),
            status: newStatus,
            updated_at: now
        };

        try {
            if (isEdit) {
                const record = { ...existing, ...payload };
                await putRecord('equipment', record);
                const priceChanged = existing.daily_rate !== payload.daily_rate || existing.weekly_rate !== payload.weekly_rate || existing.monthly_rate !== payload.monthly_rate || existing.acquisition_cost !== payload.acquisition_cost;
                await logAudit({
                    user,
                    action: priceChanged ? 'Update Equipment & Pricing' : 'Update Equipment',
                    entityType: 'equipment',
                    entityId: record.equipment_id,
                    details: `${record.equipment_name} (${record.serial_number})`
                });
                toast('Equipment updated.', 'success');
            } else {
                const existingIds = new Set(allEq.map(e => e.equipment_id));
                const record = {
                    ...payload,
                    equipment_id: generateEquipmentId(existingIds),
                    status: 'Available',
                    created_at: now
                };
                await addRecord('equipment', record);
                await logAudit({ user, action: 'Create Equipment', entityType: 'equipment', entityId: record.equipment_id, details: `${record.equipment_name} (${record.serial_number})` });
                toast(`Added ${record.equipment_id}.`, 'success');
            }
            notifyCriticalWrite('equipment_saved');
            modal.close();
            if (onSaved) onSaved();
        } catch (ex) {
            err.textContent = ex.message || 'Failed to save equipment.';
            err.classList.remove('hidden');
        }
    });
}

async function deleteEquipmentSafe(eq, user, reload) {
    if (!hasPermission(user, 'equipment:delete')) {
        toast('Only Administrators can delete equipment.', 'error');
        return;
    }
    if (eq.status === 'Rented') {
        toast('Cannot delete equipment that is currently Rented. Process return first.', 'error');
        return;
    }
    const rentals = await getAll('rentals');
    const referencedActive = rentals.some(r => r.status === 'Active' && (r.rental_items || []).some(it => it.equipment_id === eq.equipment_id));
    if (referencedActive) {
        toast('Cannot delete equipment linked to an active rental contract.', 'error');
        return;
    }
    const ok = await confirmDialog({
        title: 'Delete Equipment?',
        message: `Permanently delete ${eq.equipment_name} (${eq.equipment_id} / S/N: ${eq.serial_number})?`,
        confirmText: 'Delete',
        variant: 'danger'
    });
    if (!ok) return;
    await deleteRecord('equipment', eq.id);
    await logAudit({ user, action: 'Delete Equipment', entityType: 'equipment', entityId: eq.equipment_id, details: `${eq.equipment_name} (${eq.serial_number})` });
    notifyCriticalWrite('equipment_deleted');
    toast('Equipment deleted.', 'success');
    reload();
}

export function openCategoryModal(existing, { user, onSaved }) {
    const isEdit = Boolean(existing);
    const modal = openModal({
        title: isEdit ? 'Edit Category' : 'Add Equipment Category',
        size: 'sm',
        body: `
            <form id="catForm">
                <div class="form-group">
                    <label class="form-label">Category Name *</label>
                    <input type="text" id="catName" class="form-control" value="${esc(existing?.category_name || '')}" placeholder="e.g. Syringe Pump" required />
                </div>
                <div class="form-grid-2">
                    <div class="form-group">
                        <label class="form-label">Type</label>
                        <select id="catType" class="form-control">
                            ${['Rental Equipment', 'Sale / Consumable', 'Service'].map(t => `<option value="${t}" ${existing?.type === t ? 'selected' : ''}>${t}</option>`).join('')}
                        </select>
                    </div>
                    <div class="form-group">
                        <label class="form-label">HSN / SAC</label>
                        <input type="text" id="catHsn" class="form-control mono" value="${esc(existing?.hsn_sac || '9018')}" maxlength="8" />
                    </div>
                </div>
                <div class="form-group">
                    <label class="form-label">Default GST Rate (%)</label>
                    <select id="catGst" class="form-control">
                        ${[0, 5, 12, 18].map(r => `<option value="${r}" ${(existing?.default_gst_rate ?? 12) === r ? 'selected' : ''}>${r}%</option>`).join('')}
                    </select>
                </div>
                <div id="catErr" class="inline-alert inline-alert-danger hidden"></div>
            </form>
        `,
        footer: `
            <button type="button" class="btn btn-outline" data-dismiss-modal>Cancel</button>
            <button type="button" class="btn btn-primary" id="saveCatBtn">${isEdit ? 'Save' : 'Add Category'}</button>
        `
    });

    modal.el.querySelector('#saveCatBtn').addEventListener('click', async () => {
        const err = modal.el.querySelector('#catErr');
        err.classList.add('hidden');
        const name = modal.el.querySelector('#catName').value.trim();
        if (!name) { err.textContent = 'Category name is required.'; err.classList.remove('hidden'); return; }

        const allCats = await getAll('categories');
        const dup = allCats.find(c => c.category_name.toLowerCase() === name.toLowerCase() && (!isEdit || c.id !== existing.id));
        if (dup) { err.textContent = 'That category already exists.'; err.classList.remove('hidden'); return; }

        const payload = {
            category_name: name,
            type: modal.el.querySelector('#catType').value,
            hsn_sac: modal.el.querySelector('#catHsn').value.trim() || '9973',
            default_gst_rate: Number(modal.el.querySelector('#catGst').value) || 0,
            updated_at: new Date().toISOString()
        };

        if (isEdit) {
            const oldName = existing.category_name;
            await putRecord('categories', { ...existing, ...payload });
            if (oldName !== name) {
                const eqs = await getAll('equipment');
                for (const eq of eqs) {
                    if (eq.category === oldName) {
                        eq.category = name;
                        await putRecord('equipment', eq);
                    }
                }
            }
            await logAudit({ user, action: 'Update Category', entityType: 'category', details: `${oldName} → ${name}` });
            toast('Category updated.', 'success');
        } else {
            await addRecord('categories', { ...payload, created_at: new Date().toISOString() });
            await logAudit({ user, action: 'Create Category', entityType: 'category', details: name });
            toast('Category added.', 'success');
        }
        notifyCriticalWrite('category_saved');
        modal.close();
        if (onSaved) onSaved(name);
    });
}

/** Generate downloadable branded Medisolle PNG QR Code Label */
export function showEquipmentQRModal(eq) {
    const modal = openModal({
        title: 'Equipment QR Label',
        subtitle: 'Print and affix this weatherproof label to the medical device chassis.',
        size: 'sm',
        body: `
            <div class="qr-preview-wrap">
                <canvas id="qrLabelCanvas" class="qr-label-canvas"></canvas>
            </div>
            <div class="qr-meta text-center mt-2">
                <strong>${esc(eq.equipment_name)}</strong>
                <div class="muted text-sm">${esc(eq.equipment_id)} · S/N: ${esc(eq.serial_number)}</div>
            </div>
        `,
        footer: `
            <button type="button" class="btn btn-outline" data-dismiss-modal>Close</button>
            <button type="button" class="btn btn-outline" id="printQrBtn">${icon('printer', 15)} Print</button>
            <button type="button" class="btn btn-primary" id="downloadQrBtn">${icon('download', 15)} Download PNG</button>
        `
    });

    const outCanvas = modal.el.querySelector('#qrLabelCanvas');
    const qrOnly = document.createElement('canvas');
    renderQRToCanvas(qrOnly, eq.equipment_id, 280, '#003BA3', '#FFFFFF');

    // Compose crisp printable label card on canvas
    outCanvas.width = 420;
    outCanvas.height = 510;
    const ctx = outCanvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, 420, 510);

    // Outer border
    ctx.strokeStyle = '#0052CC';
    ctx.lineWidth = 6;
    ctx.strokeRect(10, 10, 400, 490);

    // Top band
    ctx.fillStyle = '#0052CC';
    ctx.fillRect(10, 10, 400, 68);
    ctx.fillStyle = '#00A896';
    ctx.fillRect(10, 74, 400, 6);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 28px Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('MEDISOLLE', 210, 44);
    ctx.font = '600 13px Arial, sans-serif';
    ctx.fillStyle = '#CFE4FF';
    ctx.fillText('KEEPING HOPES ALIVE  |  +91 9820141131', 210, 64);

    // QR graphic
    ctx.drawImage(qrOnly, 70, 96, 280, 280);

    // Label text
    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 22px monospace';
    ctx.fillText(eq.equipment_id, 210, 406);

    ctx.font = 'bold 17px Arial, sans-serif';
    const shortName = eq.equipment_name.length > 32 ? eq.equipment_name.slice(0, 31) + '…' : eq.equipment_name;
    ctx.fillText(shortName, 210, 438);

    ctx.fillStyle = '#475569';
    ctx.font = '15px Arial, sans-serif';
    ctx.fillText(`Serial No: ${eq.serial_number}`, 210, 464);
    ctx.fillStyle = '#00A896';
    ctx.font = 'bold 13px Arial, sans-serif';
    ctx.fillText(eq.category.toUpperCase(), 210, 486);

    modal.el.querySelector('#downloadQrBtn').addEventListener('click', () => {
        const a = document.createElement('a');
        a.download = `QR_${eq.equipment_id}_${eq.serial_number.replace(/[^a-zA-Z0-9_-]/g, '')}.png`;
        a.href = outCanvas.toDataURL('image/png');
        a.click();
    });

    modal.el.querySelector('#printQrBtn').addEventListener('click', () => {
        const dataUrl = outCanvas.toDataURL('image/png');
        const w = window.open('', '_blank', 'width=480,height=580');
        if (!w) { toast('Popup blocked. Use Download PNG to print.', 'warning'); return; }
        w.document.write(`<html><head><title>QR ${esc(eq.equipment_id)}</title></head><body style="margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;"><img src="${dataUrl}" style="width:320px;" onload="window.print()" /></body></html>`);
        w.document.close();
    });
}

/**
 * Live Camera QR Scanner (html5-qrcode) + Manual ID/Serial Fallback
 * Looks up the equipment asset and presents instant quick actions (View, Dispatch, Return, Sanitize).
 */
export function openQRScanner({ user, navigate, actions, onPicked = null }) {
    let scanner = null;
    let stopped = false;

    const stopScanner = async () => {
        if (scanner && !stopped) {
            stopped = true;
            try {
                if (scanner.isScanning) await scanner.stop();
                scanner.clear();
            } catch {}
        }
    };

    const modal = openModal({
        title: 'Scan Equipment QR Code',
        subtitle: 'Point your phone/webcam camera at a Medisolle QR label, or type/scan via USB barcode gun.',
        size: 'md',
        onClose: () => { stopScanner(); },
        body: `
            <div id="qrReaderBox" class="qr-reader-box"></div>
            <div id="qrCamStatus" class="muted text-xs text-center mt-2">Initializing camera…</div>

            <div class="auth-divider"><span>OR ENTER / SCAN MANUALLY</span></div>
            <form id="qrManualForm" class="search-form-inline">
                <input type="text" id="qrManualInput" class="form-control" placeholder="EQ-2312261105 or Serial Number" autocomplete="off" />
                <button type="submit" class="btn btn-primary btn-sm">${icon('search', 15)} Lookup</button>
            </form>
            <div id="qrScanResult" class="mt-3"></div>
        `,
        footer: `<button type="button" class="btn btn-outline" data-dismiss-modal>Close</button>`
    });

    const handleLookup = async (rawCode) => {
        const code = String(rawCode || '').trim().replace(/^MEDISOLLE-UNIT:/i, '');
        if (!code) return;
        const resultDiv = modal.el.querySelector('#qrScanResult');
        const allEq = await getAll('equipment');
        const eq = allEq.find(e =>
            e.equipment_id.toLowerCase() === code.toLowerCase() ||
            e.serial_number.toLowerCase() === code.toLowerCase()
        );

        if (!eq) {
            resultDiv.innerHTML = `<div class="inline-alert inline-alert-danger">No equipment found matching "<strong>${esc(code)}</strong>".</div>`;
            return;
        }

        if (onPicked) {
            await stopScanner();
            modal.close();
            onPicked(eq);
            return;
        }

        await stopScanner();
        const canEdit = hasPermission(user, 'equipment:edit');
        resultDiv.innerHTML = `
            <div class="scan-result-card">
                <div class="scan-result-head">
                    <div>
                        <div class="mono text-xs muted">${esc(eq.equipment_id)}</div>
                        <h4>${esc(eq.equipment_name)}</h4>
                        <div class="muted text-sm">${esc(eq.category)} · S/N: ${esc(eq.serial_number)}</div>
                    </div>
                    ${statusBadge(eq.status)}
                </div>
                <div class="scan-result-actions">
                    ${eq.status === 'Available' ? `<button type="button" class="btn btn-primary btn-sm" id="scanDispatchBtn">${icon('rentals', 15)} Dispatch to Rental</button>` : ''}
                    ${eq.status === 'Rented' ? `<button type="button" class="btn btn-teal btn-sm" id="scanReturnBtn">${icon('returnIcon', 15)} View Rental / Return</button>` : ''}
                    ${eq.status === 'Maintenance' ? `<button type="button" class="btn btn-warning btn-sm" id="scanMaintBtn">${icon('clipboardCheck', 15)} Open Sanitization Checklist</button>` : ''}
                    <button type="button" class="btn btn-outline btn-sm" id="scanQrLabelBtn">${icon('qr', 15)} QR Label</button>
                    ${canEdit ? `<button type="button" class="btn btn-outline btn-sm" id="scanEditBtn">${icon('edit', 15)} Edit</button>` : ''}
                </div>
            </div>
        `;

        resultDiv.querySelector('#scanDispatchBtn')?.addEventListener('click', () => {
            modal.close();
            navigate('rentals');
            setTimeout(() => actions.openNewRental?.({ preselectEquipmentId: eq.id }), 80);
        });
        resultDiv.querySelector('#scanReturnBtn')?.addEventListener('click', () => {
            modal.close();
            navigate('rentals');
        });
        resultDiv.querySelector('#scanMaintBtn')?.addEventListener('click', () => {
            modal.close();
            navigate('maintenance');
        });
        resultDiv.querySelector('#scanQrLabelBtn')?.addEventListener('click', () => showEquipmentQRModal(eq));
        resultDiv.querySelector('#scanEditBtn')?.addEventListener('click', () => {
            modal.close();
            openEquipmentModal(eq, { user, onSaved: () => navigate('equipment') });
        });
    };

    modal.el.querySelector('#qrManualForm').addEventListener('submit', (e) => {
        e.preventDefault();
        handleLookup(modal.el.querySelector('#qrManualInput').value);
    });

    // Attempt camera init gracefully
    if (window.Html5Qrcode) {
        const statusEl = modal.el.querySelector('#qrCamStatus');
        try {
            scanner = new window.Html5Qrcode('qrReaderBox');
            scanner.start(
                { facingMode: 'environment' },
                { fps: 10, qrbox: { width: 220, height: 220 } },
                (decodedText) => {
                    statusEl.textContent = `Scanned: ${decodedText}`;
                    handleLookup(decodedText);
                },
                () => {}
            ).then(() => {
                statusEl.textContent = 'Camera active — align QR code inside the frame.';
            }).catch((err) => {
                statusEl.textContent = `Camera unavailable (${err?.message || 'permission denied or no webcam'}). Use manual entry below.`;
            });
        } catch (err) {
            statusEl.textContent = 'Camera scanner unavailable on this device. Use manual lookup below.';
        }
    } else {
        modal.el.querySelector('#qrCamStatus').textContent = 'Camera module not loaded. Use manual lookup below.';
    }
}

export async function getEquipmentById(id) {
    return getByKey('equipment', Number(id));
}

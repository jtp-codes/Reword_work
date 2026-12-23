/**
 * Rental Desk, Pro-Forma Quotation Builder & Return / Deposit Reconciliation
 * - Multi-equipment serialized cart + optional disposables / services line items (Sleep Study, Nursing)
 * - Per-item rate override, Daily / Weekly / Monthly / Custom auto end-date calculation (editable)
 * - Pure Indian GST engine (12% / 18% / 5%, Inclusive vs Exclusive, CGST+SGST vs IGST)
 * - Security Deposit strictly isolated as non-taxable refundable liability
 * - Return workflow calculates late days, condition, deductions & deposit refund, and automatically
 *   routes every returned serialized asset to Maintenance/Sanitization with a pending checklist task.
 * - Generates branded PDF Tax Invoices, Pro-Forma Quotations & Delivery Gate Passes (jsPDF + UPI QR).
 */

import {
    addRecord,
    deleteRecord,
    getAll,
    getAllCustomersDecrypted,
    getByKey,
    getCustomerDecryptedByCustomerId,
    getShopSettings,
    logAudit,
    nextDocumentNumber,
    notifyCriticalWrite,
    putRecord
} from '../db/indexeddb.js';
import { HSN_SAC_OPTIONS, PAYMENT_MODES, SANITIZATION_CHECKLIST_ITEMS } from '../utils/config.js';
import {
    buildWhatsAppURL,
    daysBetween,
    daysUntil,
    esc,
    formatDate,
    formatINR,
    generateMaintenanceLogId,
    generateRentalId,
    round2,
    todayISO
} from '../utils/formatters.js';
import { calculateEndDateFromPeriod, calculateGSTBreakdown, calculateReturnSettlement, detectSupplyType } from '../utils/gst.js';
import { icon } from '../utils/icons.js';
import { generateDeliveryChallanPDF, generateInvoiceOrQuotationPDF } from '../utils/pdf.js';
import { confirmDialog, debounce, emptyState, openModal, statusBadge, toast } from '../utils/ui.js';
import { hasPermission } from './auth.js';
import { openCustomerModal } from './customers.js';
import { openQRScanner } from './equipment.js';

let statusFilterState = 'All';

export async function renderRentals(container, { user, actions }) {
    const canDelete = hasPermission(user, 'rentals:delete');
    const rentals = await getAll('rentals');
    const sorted = [...rentals].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));

    const activeCount = sorted.filter(r => r.status === 'Active').length;
    const overdueCount = sorted.filter(r => r.status === 'Active' && (daysUntil(r.end_date) ?? 1) < 0).length;
    const returnedCount = sorted.filter(r => r.status === 'Returned').length;

    container.innerHTML = `
        <div class="page-head">
            <div>
                <h2 class="page-title">Rental Desk &amp; Returns</h2>
                <p class="page-subtitle">Create rental contracts or quotations with Indian GST, generate UPI PDF invoices, and reconcile returns &amp; deposits</p>
            </div>
            <div class="page-actions">
                <button type="button" class="btn btn-outline btn-sm" id="newQuoteBtn">${icon('reports', 16)} Quotation</button>
                <button type="button" class="btn btn-primary btn-sm" id="newRentalBtn">${icon('plus', 16)} Create Rental</button>
            </div>
        </div>

        <div class="tabs-bar">
            <button type="button" class="tab-btn ${statusFilterState === 'All' ? 'active' : ''}" data-rstatus="All">All <span class="tab-count">${sorted.length}</span></button>
            <button type="button" class="tab-btn ${statusFilterState === 'Active' ? 'active' : ''}" data-rstatus="Active">Active <span class="tab-count">${activeCount}</span></button>
            <button type="button" class="tab-btn ${statusFilterState === 'Overdue' ? 'active' : ''}" data-rstatus="Overdue">Overdue <span class="tab-count ${overdueCount > 0 ? 'tab-count-danger' : ''}">${overdueCount}</span></button>
            <button type="button" class="tab-btn ${statusFilterState === 'Returned' ? 'active' : ''}" data-rstatus="Returned">Returned <span class="tab-count">${returnedCount}</span></button>
        </div>

        <div class="ms-card">
            <div class="filter-bar">
                <div class="search-box">
                    ${icon('search', 16)}
                    <input type="text" id="rntSearchInput" class="form-control" placeholder="Search by Rental ID, Invoice No., Customer, Equipment, or Serial..." />
                </div>
            </div>
            <div id="rntTableWrap"></div>
        </div>
    `;

    const draw = () => {
        const q = (container.querySelector('#rntSearchInput').value || '').toLowerCase().trim();
        const filtered = sorted.filter(r => {
            if (statusFilterState === 'Active' && r.status !== 'Active') return false;
            if (statusFilterState === 'Returned' && r.status !== 'Returned') return false;
            if (statusFilterState === 'Overdue' && !(r.status === 'Active' && (daysUntil(r.end_date) ?? 1) < 0)) return false;
            if (q) {
                const itemsText = (r.rental_items || []).map(i => `${i.equipment_name} ${i.serial_number || ''}`).join(' ');
                const hay = `${r.rental_id} ${r.invoice_no || ''} ${r.customer_name} ${itemsText}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });

        const wrap = container.querySelector('#rntTableWrap');
        if (filtered.length === 0) {
            wrap.innerHTML = emptyState(
                'rentals',
                sorted.length === 0 ? 'No rentals recorded yet' : 'No matching rentals',
                sorted.length === 0 ? 'Create your first rental contract, generate a quotation, or import your paper register.' : 'Try a different status tab or search term.',
                sorted.length === 0 ? `<button type="button" class="btn btn-primary btn-sm" id="emptyNewRental">${icon('plus', 15)} Create Rental</button>` : ''
            );
            wrap.querySelector('#emptyNewRental')?.addEventListener('click', () =>
                openRentalBuilderModal({ user, mode: 'rental', actions, onSaved: () => renderRentals(container, { user, actions }) })
            );
            return;
        }

        wrap.innerHTML = `
            <div class="table-wrap">
                <table class="ms-table">
                    <thead>
                        <tr>
                            <th>Contract / Invoice</th>
                            <th>Customer</th>
                            <th>Items</th>
                            <th>Start → Due</th>
                            <th class="text-right">Total / Deposit</th>
                            <th>Status</th>
                            <th class="text-right">Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${filtered.map(r => {
                            const d = r.status === 'Active' ? daysUntil(r.end_date) : null;
                            const isOverdue = d !== null && d < 0;
                            const displayStatus = isOverdue ? 'Overdue' : r.status;
                            const itemCount = (r.rental_items || []).length;
                            const firstItem = r.rental_items?.[0]?.equipment_name || '—';
                            return `
                                <tr>
                                    <td>
                                        <strong class="mono">${esc(r.rental_id)}</strong>
                                        ${r.invoice_no ? `<div class="muted text-xs">${esc(r.invoice_no)}</div>` : ''}
                                    </td>
                                    <td>
                                        <strong>${esc(r.customer_name)}</strong>
                                        <div class="muted text-xs">${esc(r.payment_status || 'Pending')}${r.gst_applicable ? ` · GST ${r.gst_rate}%` : ' · Non-GST'}</div>
                                    </td>
                                    <td>
                                        <div class="text-sm">${esc(firstItem)}</div>
                                        ${itemCount > 1 ? `<div class="muted text-xs">+ ${itemCount - 1} more item${itemCount > 2 ? 's' : ''}</div>` : `<div class="muted text-xs">${esc(r.rental_items?.[0]?.serial_number || '')}</div>`}
                                    </td>
                                    <td class="tabular text-xs">
                                        <div>${formatDate(r.start_date)} → <strong>${formatDate(r.end_date)}</strong></div>
                                        <div class="${isOverdue ? 'text-danger' : 'muted'}">
                                            ${r.status === 'Returned'
                                                ? `Returned ${formatDate(r.actual_return_date)}`
                                                : (isOverdue ? `${Math.abs(d)}d overdue` : d === 0 ? 'Due today' : `${d}d left`)}
                                        </div>
                                    </td>
                                    <td class="text-right tabular">
                                        <strong>${formatINR(r.grand_total)}</strong>
                                        ${Number(r.security_deposit) > 0 ? `<div class="muted text-xs">Dep: ${formatINR(r.security_deposit, false)}</div>` : ''}
                                    </td>
                                    <td>${statusBadge(displayStatus)}</td>
                                    <td class="text-right">
                                        <div class="action-group">
                                            <button type="button" class="icon-btn" title="View Details & PDFs" data-view="${r.id}">${icon('eye', 15)}</button>
                                            <button type="button" class="icon-btn" title="Download Invoice PDF" data-inv="${r.id}">${icon('reports', 15)}</button>
                                            <button type="button" class="icon-btn" title="Delivery Challan / Gate Pass" data-dc="${r.id}">${icon('truck', 15)}</button>
                                            ${r.status === 'Active' ? `<button type="button" class="icon-btn icon-btn-teal" title="Process Return & Deposit Refund" data-ret="${r.id}">${icon('returnIcon', 15)}</button>` : ''}
                                            ${canDelete ? `<button type="button" class="icon-btn icon-btn-danger" title="Delete Record" data-del="${r.id}">${icon('trash', 15)}</button>` : ''}
                                        </div>
                                    </td>
                                </tr>
                            `;
                        }).join('')}
                    </tbody>
                </table>
            </div>
        `;

        wrap.querySelectorAll('[data-view]').forEach(btn => btn.addEventListener('click', () => {
            const r = filtered.find(x => x.id === Number(btn.dataset.view));
            if (r) openRentalDetailModal(r, { user, onChanged: () => renderRentals(container, { user, actions }) });
        }));
        wrap.querySelectorAll('[data-inv]').forEach(btn => btn.addEventListener('click', async () => {
            const r = filtered.find(x => x.id === Number(btn.dataset.inv));
            if (r) await downloadRentalPDF(r, 'INVOICE', user);
        }));
        wrap.querySelectorAll('[data-dc]').forEach(btn => btn.addEventListener('click', async () => {
            const r = filtered.find(x => x.id === Number(btn.dataset.dc));
            if (r) await downloadRentalPDF(r, 'CHALLAN', user);
        }));
        wrap.querySelectorAll('[data-ret]').forEach(btn => btn.addEventListener('click', () => {
            const r = filtered.find(x => x.id === Number(btn.dataset.ret));
            if (r) openReturnModal(r, { user, onDone: () => renderRentals(container, { user, actions }) });
        }));
        wrap.querySelectorAll('[data-del]').forEach(btn => btn.addEventListener('click', async () => {
            const r = filtered.find(x => x.id === Number(btn.dataset.del));
            if (r) await deleteRentalSafe(r, user, () => renderRentals(container, { user, actions }));
        }));
    };

    container.querySelectorAll('[data-rstatus]').forEach(btn => {
        btn.addEventListener('click', () => {
            statusFilterState = btn.dataset.rstatus;
            renderRentals(container, { user, actions });
        });
    });
    container.querySelector('#rntSearchInput').addEventListener('input', debounce(draw, 120));
    container.querySelector('#newRentalBtn').addEventListener('click', () =>
        openRentalBuilderModal({ user, mode: 'rental', actions, onSaved: () => renderRentals(container, { user, actions }) })
    );
    container.querySelector('#newQuoteBtn').addEventListener('click', () =>
        openRentalBuilderModal({ user, mode: 'quotation', actions, onSaved: () => renderRentals(container, { user, actions }) })
    );
    draw();
}

async function downloadRentalPDF(rental, docType, user) {
    try {
        const [customer, shop] = await Promise.all([
            getCustomerDecryptedByCustomerId(rental.customer_id, false),
            getShopSettings()
        ]);
        if (docType === 'CHALLAN') {
            generateDeliveryChallanPDF({ rental, customer, shop });
            toast('Delivery Challan PDF downloaded.', 'success');
        } else if (docType === 'QUOTATION') {
            generateInvoiceOrQuotationPDF({ rental, customer, shop, docType: 'QUOTATION' });
            toast('Pro-Forma Quotation PDF downloaded.', 'success');
        } else {
            generateInvoiceOrQuotationPDF({ rental, customer, shop, docType: 'INVOICE' });
            toast('Tax Invoice PDF downloaded.', 'success');
        }
        await logAudit({ user, action: `Export ${docType} PDF`, entityType: 'rental', entityId: rental.rental_id, details: rental.customer_name });
    } catch (err) {
        console.error('PDF error:', err);
        toast('PDF generation failed: ' + err.message, 'error');
    }
}

/**
 * Rental Contract & Pro-Forma Quotation Builder Modal
 */
export async function openRentalBuilderModal({ user, mode = 'rental', preselectEquipmentId = null, actions = {}, onSaved }) {
    const isQuote = mode === 'quotation';
    const [customers, allEquipment, categories, shop] = await Promise.all([
        getAllCustomersDecrypted(false),
        getAll('equipment'),
        getAll('categories'),
        getShopSettings()
    ]);

    const availableEq = allEquipment.filter(e => e.status === 'Available');
    let cart = [];

    if (preselectEquipmentId) {
        const pre = availableEq.find(e => e.id === Number(preselectEquipmentId));
        if (pre) {
            cart.push({
                equipment_db_id: pre.id,
                equipment_id: pre.equipment_id,
                equipment_name: pre.equipment_name,
                serial_number: pre.serial_number,
                category: pre.category,
                hsn_sac: pre.hsn_sac || shop.default_sac_rental || '9973',
                daily_rate: pre.daily_rate || 0,
                weekly_rate: pre.weekly_rate || 0,
                monthly_rate: pre.monthly_rate || 0,
                rental_rate: pre.monthly_rate || pre.daily_rate || 0,
                duration: 1,
                subtotal: pre.monthly_rate || pre.daily_rate || 0,
                is_addon: false
            });
        }
    }

    const modal = openModal({
        title: isQuote ? 'Generate Pro-Forma Quotation' : 'Create New Rental Contract',
        subtitle: isQuote
            ? 'Does NOT reserve inventory. Exports a branded Medisolle PDF quotation valid for 7 days.'
            : 'Multi-equipment cart with Indian GST compliance, isolated refundable deposit & instant PDF invoice/gate pass.',
        size: 'xl',
        closeOnBackdrop: false,
        body: `
            <form id="rentalForm">
                <div class="form-grid-3">
                    <div class="form-group">
                        <label class="form-label">Customer *</label>
                        <div class="input-with-btn">
                            <select id="rCust" class="form-control" required>
                                <option value="">Select Customer</option>
                                ${customers.filter(c => c.status === 'Active').map(c =>
                                    `<option value="${esc(c.customer_id)}" data-state="${esc(c.state || 'Maharashtra')}" data-code="${esc(c.state_code || '27')}" data-name="${esc(c.customer_name)}" data-gstin="${esc(c.gstin || '')}">${esc(c.customer_name)} (${esc(c.phone)})</option>`
                                ).join('')}
                            </select>
                            <button type="button" class="input-addon-btn" id="quickAddCustBtn" title="Quick Add Customer">${icon('plus', 15)}</button>
                        </div>
                    </div>
                    <div class="form-group">
                        <label class="form-label">Billing Period *</label>
                        <select id="rPeriod" class="form-control">
                            <option value="Daily">Daily</option>
                            <option value="Weekly">Weekly</option>
                            <option value="Monthly" selected>Monthly</option>
                            <option value="Custom">Custom (Days)</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label class="form-label">Duration (<span id="rDurLabel">Months</span>) *</label>
                        <input type="number" id="rDuration" class="form-control tabular" min="1" value="1" required />
                    </div>
                </div>

                <div class="form-grid-3">
                    <div class="form-group">
                        <label class="form-label">Start Date *</label>
                        <input type="date" id="rStartDate" class="form-control" value="${todayISO()}" required />
                    </div>
                    <div class="form-group">
                        <label class="form-label">End / Due Date * <span class="muted">(auto, editable)</span></label>
                        <input type="date" id="rEndDate" class="form-control" required />
                    </div>
                    <div class="form-group">
                        <label class="form-label">Supply Type (GST Jurisdiction)</label>
                        <select id="rSupplyType" class="form-control">
                            <option value="intra">Intra-State (CGST + SGST)</option>
                            <option value="inter">Inter-State (IGST)</option>
                        </select>
                    </div>
                </div>

                <div class="form-section-title">
                    <span>${icon('equipment', 14)} Equipment Selection (${availableEq.length} available)</span>
                    <button type="button" class="btn btn-outline btn-xs" id="cartScanQrBtn">${icon('scan', 13)} Scan QR to Add</button>
                </div>
                <div class="eq-picker-row">
                    <select id="rCatFilter" class="form-control">
                        <option value="ALL">All Categories</option>
                        ${categories.map(c => `<option value="${esc(c.category_name)}">${esc(c.category_name)}</option>`).join('')}
                    </select>
                    <input type="text" id="rEqSearch" class="form-control" placeholder="Search available equipment by name or serial..." />
                    <select id="rEqSelect" class="form-control"></select>
                    <button type="button" class="btn btn-teal btn-sm" id="addToCartBtn">${icon('plus', 15)} Add</button>
                </div>

                <div class="addon-bar mt-2">
                    <button type="button" class="btn btn-outline btn-xs" id="addConsumableBtn">${icon('plus', 13)} Add Disposable / Service Line (Masks, Tubing, Sleep Study, Nursing)</button>
                </div>

                <div id="rCartWrap" class="cart-list mt-3"></div>

                <div class="form-grid-2 mt-4">
                    <div class="gst-panel">
                        <label class="checkbox-row">
                            <input type="checkbox" id="rGstToggle" />
                            <strong>Apply Indian GST</strong>
                        </label>
                        <div id="rGstControls" class="hidden mt-3">
                            <div class="form-grid-2">
                                <div class="form-group">
                                    <label class="form-label">GST Slab</label>
                                    <select id="rGstRate" class="form-control">
                                        <option value="18" ${shop.default_gst_rate === 18 ? 'selected' : ''}>18% (Standard Rental / SAC 9973)</option>
                                        <option value="12" ${shop.default_gst_rate === 12 ? 'selected' : ''}>12% (Medical Devices / HSN 9018–9019)</option>
                                        <option value="5" ${shop.default_gst_rate === 5 ? 'selected' : ''}>5% (Wheelchairs / Essential Aids)</option>
                                        <option value="0" ${shop.default_gst_rate === 0 ? 'selected' : ''}>0% (Exempt Healthcare Service)</option>
                                    </select>
                                </div>
                                <div class="form-group">
                                    <label class="form-label">Calculation Mode</label>
                                    <select id="rGstMode" class="form-control">
                                        <option value="exclusive" selected>Exclusive (Add GST on top)</option>
                                        <option value="inclusive">Inclusive (GST already in rates)</option>
                                    </select>
                                </div>
                            </div>
                        </div>

                        <div class="form-grid-3 mt-3">
                            <div class="form-group">
                                <label class="form-label">Delivery Charges (₹)</label>
                                <input type="number" id="rDelivery" class="form-control tabular" min="0" step="0.01" value="0" />
                            </div>
                            <div class="form-group">
                                <label class="form-label">Discount (₹)</label>
                                <input type="number" id="rDiscount" class="form-control tabular" min="0" step="0.01" value="0" />
                            </div>
                            <div class="form-group">
                                <label class="form-label">Security Deposit (₹)</label>
                                <input type="number" id="rDeposit" class="form-control tabular" min="0" step="0.01" value="0" />
                                <small class="muted">Non-taxable refundable</small>
                            </div>
                        </div>

                        ${!isQuote ? `
                            <div class="form-grid-3 mt-2">
                                <div class="form-group">
                                    <label class="form-label">Payment Mode</label>
                                    <select id="rPayMode" class="form-control">
                                        ${PAYMENT_MODES.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('')}
                                    </select>
                                </div>
                                <div class="form-group">
                                    <label class="form-label">Amount Paid Now (₹)</label>
                                    <input type="number" id="rAmountPaid" class="form-control tabular" min="0" step="0.01" value="0" />
                                </div>
                                <div class="form-group">
                                    <label class="form-label">Notes / Accessories</label>
                                    <input type="text" id="rNotes" class="form-control" placeholder="e.g. With mask & humidifier" />
                                </div>
                            </div>
                        ` : `
                            <div class="form-group mt-2">
                                <label class="form-label">Proposal Notes</label>
                                <input type="text" id="rNotes" class="form-control" placeholder="Valid 7 days, subject to stock availability" />
                            </div>
                        `}
                    </div>

                    <div class="summary-panel" id="rSummaryBox"></div>
                </div>

                <div id="rErr" class="inline-alert inline-alert-danger hidden mt-3"></div>
            </form>
        `,
        footer: `
            <button type="button" class="btn btn-outline" data-dismiss-modal>Cancel</button>
            <button type="button" class="btn btn-primary" id="rSaveBtn">
                ${isQuote ? `${icon('download', 15)} Export Quotation PDF` : `${icon('checkCircle', 15)} Confirm & Create Rental`}
            </button>
        `
    });

    const custSel = modal.el.querySelector('#rCust');
    const periodSel = modal.el.querySelector('#rPeriod');
    const durInput = modal.el.querySelector('#rDuration');
    const durLabel = modal.el.querySelector('#rDurLabel');
    const startInput = modal.el.querySelector('#rStartDate');
    const endInput = modal.el.querySelector('#rEndDate');
    const supplySel = modal.el.querySelector('#rSupplyType');
    const catFilter = modal.el.querySelector('#rCatFilter');
    const eqSearch = modal.el.querySelector('#rEqSearch');
    const eqSelect = modal.el.querySelector('#rEqSelect');
    const gstToggle = modal.el.querySelector('#rGstToggle');
    const gstControls = modal.el.querySelector('#rGstControls');

    const updateEndDate = () => {
        const p = periodSel.value;
        durLabel.textContent = p === 'Weekly' ? 'Weeks' : p === 'Monthly' ? 'Months' : 'Days';
        endInput.value = calculateEndDateFromPeriod(startInput.value, p, durInput.value);
        syncCartRatesAndTotals();
    };

    endInput.addEventListener('change', () => {
        const diff = Math.max(1, daysBetween(startInput.value, endInput.value));
        const p = periodSel.value;
        durInput.value = p === 'Weekly' ? Math.max(1, Math.round(diff / 7))
            : p === 'Monthly' ? Math.max(1, Math.round(diff / 30))
            : diff;
        syncCartRatesAndTotals();
    });

    const refreshEqDropdown = () => {
        const cat = catFilter.value;
        const q = (eqSearch.value || '').toLowerCase().trim();
        const filtered = availableEq.filter(e => {
            if (cat !== 'ALL' && e.category !== cat) return false;
            if (q && !`${e.equipment_name} ${e.serial_number} ${e.equipment_id}`.toLowerCase().includes(q)) return false;
            return true;
        });
        if (filtered.length === 0) {
            eqSelect.innerHTML = '<option value="">No available matching units</option>';
        } else {
            eqSelect.innerHTML = filtered.map(e =>
                `<option value="${e.id}">${esc(e.equipment_name)} (${esc(e.serial_number)})</option>`
            ).join('');
        }
    };

    const getRateForPeriod = (eq, period) => {
        if (period === 'Daily' || period === 'Custom') return Number(eq.daily_rate) || 0;
        if (period === 'Weekly') return Number(eq.weekly_rate) || (Number(eq.daily_rate) ? Number(eq.daily_rate) * 7 : 0);
        return Number(eq.monthly_rate) || (Number(eq.daily_rate) ? Number(eq.daily_rate) * 30 : 0);
    };

    let currentBreakdown = null;

    const recalcTotals = () => {
        const equipmentTotal = cart.reduce((s, it) => s + (Number(it.subtotal) || 0), 0);
        const delivery = parseFloat(modal.el.querySelector('#rDelivery').value) || 0;
        const discount = parseFloat(modal.el.querySelector('#rDiscount').value) || 0;
        const deposit = parseFloat(modal.el.querySelector('#rDeposit').value) || 0;
        const gstEnabled = gstToggle.checked;
        const gstRate = Number(modal.el.querySelector('#rGstRate').value) || 0;
        const gstMode = modal.el.querySelector('#rGstMode').value;
        const supplyType = supplySel.value;

        currentBreakdown = calculateGSTBreakdown({
            equipmentTotal,
            discount,
            delivery,
            deposit,
            gstEnabled,
            gstRate,
            gstMode,
            supplyType,
            hsnSac: shop.default_sac_rental || '9973'
        });

        const b = currentBreakdown;
        modal.el.querySelector('#rSummaryBox').innerHTML = `
            <h4 class="summary-title">Billing Summary</h4>
            <div class="sum-row"><span>Equipment &amp; Services</span><strong class="tabular">${formatINR(b.equipment_total)}</strong></div>
            ${b.discount > 0 ? `<div class="sum-row text-success"><span>− Discount</span><span class="tabular">− ${formatINR(b.discount)}</span></div>` : ''}
            ${b.delivery_charges > 0 ? `<div class="sum-row"><span>+ Delivery / Installation</span><span class="tabular">${formatINR(b.delivery_charges)}</span></div>` : ''}
            <div class="sum-row sum-divider"><span>Taxable Value ${b.gst_mode === 'inclusive' ? '(ex-GST)' : ''}</span><strong class="tabular">${formatINR(b.taxable_value)}</strong></div>
            ${b.gst_enabled ? (b.supply_type === 'INTER-STATE'
                ? `<div class="sum-row"><span>IGST @ ${b.igst_rate}%</span><span class="tabular">${formatINR(b.igst_amount)}</span></div>`
                : `
                    <div class="sum-row"><span>CGST @ ${b.cgst_rate}%</span><span class="tabular">${formatINR(b.cgst_amount)}</span></div>
                    <div class="sum-row"><span>SGST @ ${b.sgst_rate}%</span><span class="tabular">${formatINR(b.sgst_amount)}</span></div>
                `
            ) : `<div class="sum-row muted"><span>GST</span><span>Not Applied</span></div>`}
            <div class="sum-row sum-grand"><span>${isQuote ? 'Quoted Total' : 'Invoice Grand Total'}</span><span class="tabular">${formatINR(b.grand_total)}</span></div>
            <div class="sum-row sum-deposit">
                <span>Security Deposit <em>(Refundable, Non-Taxable)</em></span>
                <strong class="tabular">${formatINR(b.security_deposit)}</strong>
            </div>
            <div class="sum-row sum-collect">
                <span>Total to Collect (incl. Deposit)</span>
                <strong class="tabular">${formatINR(b.total_with_deposit)}</strong>
            </div>
        `;
    };

    const renderCart = () => {
        const wrap = modal.el.querySelector('#rCartWrap');
        if (cart.length === 0) {
            wrap.innerHTML = `<div class="cart-empty">No equipment or items added yet. Select an asset above or scan a QR code.</div>`;
            recalcTotals();
            return;
        }
        const p = periodSel.value;
        const unitLabel = p === 'Weekly' ? 'wk' : p === 'Monthly' ? 'mo' : 'day';
        wrap.innerHTML = cart.map((item, idx) => `
            <div class="cart-item">
                <div class="cart-item-info">
                    <strong>${esc(item.equipment_name)}</strong>
                    <div class="muted text-xs">${item.is_addon ? `Service / Disposable · HSN/SAC ${esc(item.hsn_sac)}` : `${esc(item.equipment_id)} · S/N: ${esc(item.serial_number)} · ${esc(item.category)}`}</div>
                </div>
                <div class="cart-item-controls">
                    <div>
                        <label class="text-xs muted">${item.is_addon ? 'Qty' : 'Dur (' + unitLabel + ')'}</label>
                        <input type="number" class="form-control form-control-sm tabular cart-qty" data-idx="${idx}" min="1" value="${item.duration}" ${item.is_addon ? '' : 'readonly'} />
                    </div>
                    <div>
                        <label class="text-xs muted">Rate (₹/${item.is_addon ? 'unit' : unitLabel})</label>
                        <input type="number" class="form-control form-control-sm tabular cart-rate" data-idx="${idx}" min="0" step="0.01" value="${item.rental_rate}" />
                    </div>
                    <div class="cart-sub tabular">
                        <span class="text-xs muted">Subtotal</span>
                        <strong>${formatINR(item.subtotal)}</strong>
                    </div>
                    <button type="button" class="icon-btn icon-btn-danger" data-rm="${idx}" title="Remove">${icon('close', 15)}</button>
                </div>
            </div>
        `).join('');

        wrap.querySelectorAll('.cart-rate').forEach(inp => {
            inp.addEventListener('input', () => {
                const i = Number(inp.dataset.idx);
                cart[i].rental_rate = Math.max(0, parseFloat(inp.value) || 0);
                cart[i].subtotal = round2(cart[i].rental_rate * cart[i].duration);
                const subEl = inp.closest('.cart-item')?.querySelector('.cart-sub strong');
                if (subEl) subEl.textContent = formatINR(cart[i].subtotal);
                recalcTotals();
            });
        });
        wrap.querySelectorAll('.cart-qty').forEach(inp => {
            inp.addEventListener('input', () => {
                const i = Number(inp.dataset.idx);
                if (!cart[i].is_addon) return;
                cart[i].duration = Math.max(1, parseInt(inp.value, 10) || 1);
                cart[i].subtotal = round2(cart[i].rental_rate * cart[i].duration);
                const subEl = inp.closest('.cart-item')?.querySelector('.cart-sub strong');
                if (subEl) subEl.textContent = formatINR(cart[i].subtotal);
                recalcTotals();
            });
        });
        wrap.querySelectorAll('[data-rm]').forEach(btn => {
            btn.addEventListener('click', () => {
                cart.splice(Number(btn.dataset.rm), 1);
                renderCart();
            });
        });
        recalcTotals();
    };

    const syncCartRatesAndTotals = () => {
        const dur = Math.max(1, parseInt(durInput.value, 10) || 1);
        cart.forEach(item => {
            if (!item.is_addon) {
                item.duration = dur;
                item.subtotal = round2((Number(item.rental_rate) || 0) * dur);
            }
        });
        renderCart();
    };

    const addEquipmentObjToCart = (eq) => {
        if (!eq) return;
        if (eq.status !== 'Available') {
            toast(`${eq.equipment_name} is currently "${eq.status}" and cannot be dispatched.`, 'error');
            return;
        }
        if (cart.some(c => !c.is_addon && c.equipment_db_id === eq.id)) {
            toast('That unit is already in the cart.', 'warning');
            return;
        }
        const dur = Math.max(1, parseInt(durInput.value, 10) || 1);
        const rate = getRateForPeriod(eq, periodSel.value);
        cart.push({
            equipment_db_id: eq.id,
            equipment_id: eq.equipment_id,
            equipment_name: eq.equipment_name,
            serial_number: eq.serial_number,
            category: eq.category,
            hsn_sac: eq.hsn_sac || shop.default_sac_rental || '9973',
            daily_rate: eq.daily_rate || 0,
            weekly_rate: eq.weekly_rate || 0,
            monthly_rate: eq.monthly_rate || 0,
            rental_rate: rate,
            duration: dur,
            subtotal: round2(rate * dur),
            is_addon: false
        });
        renderCart();
    };

    // Wire events
    custSel.addEventListener('change', () => {
        const opt = custSel.selectedOptions[0];
        if (opt?.value) {
            const type = detectSupplyType(shop.state_code || shop.state, opt.dataset.code || opt.dataset.state);
            supplySel.value = type;
            recalcTotals();
        }
    });
    modal.el.querySelector('#quickAddCustBtn').addEventListener('click', () => {
        openCustomerModal(null, {
            user,
            onSaved: (newCust) => {
                if (!newCust) return;
                const opt = document.createElement('option');
                opt.value = newCust.customer_id;
                opt.dataset.state = newCust.state || 'Maharashtra';
                opt.dataset.code = newCust.state_code || '27';
                opt.dataset.name = newCust.customer_name;
                opt.dataset.gstin = newCust.gstin || '';
                opt.textContent = `${newCust.customer_name} (${newCust.phone})`;
                custSel.appendChild(opt);
                custSel.value = newCust.customer_id;
                custSel.dispatchEvent(new Event('change'));
            }
        });
    });

    periodSel.addEventListener('change', () => {
        // Suggest new default rates from equipment reference rates on period switch
        cart.forEach(it => {
            if (!it.is_addon) {
                const suggested = getRateForPeriod(it, periodSel.value);
                if (suggested > 0) it.rental_rate = suggested;
            }
        });
        updateEndDate();
    });
    durInput.addEventListener('input', updateEndDate);
    startInput.addEventListener('change', updateEndDate);
    catFilter.addEventListener('change', refreshEqDropdown);
    eqSearch.addEventListener('input', debounce(refreshEqDropdown, 100));

    modal.el.querySelector('#addToCartBtn').addEventListener('click', () => {
        const eqId = Number(eqSelect.value);
        const eq = availableEq.find(e => e.id === eqId);
        if (!eq) { toast('Select an available equipment unit first.', 'warning'); return; }
        addEquipmentObjToCart(eq);
    });

    modal.el.querySelector('#cartScanQrBtn').addEventListener('click', () => {
        openQRScanner({
            user,
            navigate: () => {},
            actions,
            onPicked: (eq) => addEquipmentObjToCart(eq)
        });
    });

    modal.el.querySelector('#addConsumableBtn').addEventListener('click', () => {
        const addonModal = openModal({
            title: 'Add Disposable / Service Item',
            size: 'sm',
            body: `
                <div class="form-group">
                    <label class="form-label">Item / Service Description *</label>
                    <input type="text" id="aoName" class="form-control" placeholder="e.g. BiPAP Full-Face Mask / Sleep Study / Nursing Shift" required />
                </div>
                <div class="form-grid-3">
                    <div class="form-group">
                        <label class="form-label">HSN/SAC</label>
                        <select id="aoHsn" class="form-control">
                            ${HSN_SAC_OPTIONS.map(h => `<option value="${h.code}" ${h.code === '9019' ? 'selected' : ''}>${h.code}</option>`).join('')}
                        </select>
                    </div>
                    <div class="form-group">
                        <label class="form-label">Qty *</label>
                        <input type="number" id="aoQty" class="form-control tabular" min="1" value="1" />
                    </div>
                    <div class="form-group">
                        <label class="form-label">Unit Rate (₹) *</label>
                        <input type="number" id="aoRate" class="form-control tabular" min="0" step="0.01" value="0" />
                    </div>
                </div>
            `,
            footer: `
                <button type="button" class="btn btn-outline" data-dismiss-modal>Cancel</button>
                <button type="button" class="btn btn-primary" id="aoAddBtn">Add Line</button>
            `
        });
        addonModal.el.querySelector('#aoAddBtn').addEventListener('click', () => {
            const name = addonModal.el.querySelector('#aoName').value.trim();
            const qty = Math.max(1, parseInt(addonModal.el.querySelector('#aoQty').value, 10) || 1);
            const rate = Math.max(0, parseFloat(addonModal.el.querySelector('#aoRate').value) || 0);
            const hsn = addonModal.el.querySelector('#aoHsn').value;
            if (!name) { toast('Enter description.', 'warning'); return; }
            cart.push({
                equipment_db_id: null,
                equipment_id: 'SERVICE',
                equipment_name: name,
                serial_number: 'Consumable/Svc',
                category: hsn === '9993' ? 'Service' : 'Disposables & Surgical Supplies',
                hsn_sac: hsn,
                rental_rate: rate,
                duration: qty,
                subtotal: round2(rate * qty),
                is_addon: true
            });
            addonModal.close();
            renderCart();
        });
    });

    gstToggle.addEventListener('change', () => {
        gstControls.classList.toggle('hidden', !gstToggle.checked);
        recalcTotals();
    });
    ['#rGstRate', '#rGstMode', '#rSupplyType', '#rDelivery', '#rDiscount', '#rDeposit'].forEach(sel => {
        modal.el.querySelector(sel)?.addEventListener('input', recalcTotals);
        modal.el.querySelector(sel)?.addEventListener('change', recalcTotals);
    });

    // Save Rental or Export Quotation
    modal.el.querySelector('#rSaveBtn').addEventListener('click', async () => {
        const err = modal.el.querySelector('#rErr');
        err.classList.add('hidden');

        const customerId = custSel.value;
        if (!customerId) { err.textContent = 'Please select a customer.'; err.classList.remove('hidden'); return; }
        if (cart.length === 0) { err.textContent = 'Add at least one equipment item or service to the cart.'; err.classList.remove('hidden'); return; }
        if (!startInput.value || !endInput.value || endInput.value < startInput.value) {
            err.textContent = 'Valid Start Date and Due Date (on/after start date) are required.';
            err.classList.remove('hidden'); return;
        }

        const opt = custSel.selectedOptions[0];
        const b = currentBreakdown;
        const now = new Date().toISOString();

        if (isQuote) {
            const qtNo = await nextDocumentNumber('QUOTATION', shop.quotation_prefix || 'QT');
            const customer = await getCustomerDecryptedByCustomerId(customerId, false);
            const draft = {
                quotation_no: qtNo,
                rental_id: qtNo,
                customer_id: customerId,
                customer_name: opt.dataset.name,
                rental_period: periodSel.value,
                duration: Math.max(1, parseInt(durInput.value, 10) || 1),
                start_date: startInput.value,
                end_date: endInput.value,
                rental_items: cart,
                ...b,
                gst_applicable: b.gst_enabled,
                gst_amount: b.total_gst,
                notes: modal.el.querySelector('#rNotes').value.trim(),
                created_at: now
            };
            generateInvoiceOrQuotationPDF({ rental: draft, customer, shop, docType: 'QUOTATION' });
            await logAudit({ user, action: 'Generate Quotation', entityType: 'quotation', entityId: qtNo, details: `${draft.customer_name} — ${formatINR(draft.grand_total)}` });
            toast(`Quotation ${qtNo} downloaded!`, 'success');
            modal.close();
            return;
        }

        // Verify all serialized units are still Available
        for (const item of cart) {
            if (!item.is_addon) {
                const liveEq = await getByKey('equipment', item.equipment_db_id);
                if (!liveEq || liveEq.status !== 'Available') {
                    err.textContent = `${item.equipment_name} (${item.serial_number}) is no longer Available.`;
                    err.classList.remove('hidden'); return;
                }
            }
        }

        const allRentals = await getAll('rentals');
        const rntIds = new Set(allRentals.map(r => r.rental_id));
        const amountPaid = Math.max(0, parseFloat(modal.el.querySelector('#rAmountPaid').value) || 0);
        const totalDue = b.total_with_deposit;
        const paymentStatus = amountPaid >= totalDue && totalDue > 0 ? 'Paid' : amountPaid > 0 ? 'Partial' : 'Pending';
        const invNo = await nextDocumentNumber('INVOICE', shop.invoice_prefix || 'INV');

        const rental = {
            rental_id: generateRentalId(rntIds),
            invoice_no: invNo,
            customer_id: customerId,
            customer_name: opt.dataset.name,
            customer_state: opt.dataset.state || 'Maharashtra',
            customer_state_code: opt.dataset.code || '27',
            customer_gstin: opt.dataset.gstin || '',
            rental_period: periodSel.value,
            duration: Math.max(1, parseInt(durInput.value, 10) || 1),
            start_date: startInput.value,
            end_date: endInput.value,
            actual_return_date: null,
            status: 'Active',
            rental_items: cart.map(({ daily_rate, weekly_rate, monthly_rate, ...rest }) => rest),
            equipment_total: b.equipment_total,
            discount: b.discount,
            delivery_charges: b.delivery_charges,
            taxable_value: b.taxable_value,
            gst_applicable: b.gst_enabled,
            gst_rate: b.gst_rate,
            gst_mode: b.gst_mode,
            supply_type: b.supply_type,
            hsn_sac: b.hsn_sac,
            cgst_rate: b.cgst_rate,
            cgst_amount: b.cgst_amount,
            sgst_rate: b.sgst_rate,
            sgst_amount: b.sgst_amount,
            igst_rate: b.igst_rate,
            igst_amount: b.igst_amount,
            gst_amount: b.total_gst,
            grand_total: b.grand_total,
            security_deposit: b.security_deposit,
            amount_paid: amountPaid,
            payment_mode: modal.el.querySelector('#rPayMode').value,
            payment_status: paymentStatus,
            notes: modal.el.querySelector('#rNotes').value.trim(),
            created_by: user.username,
            created_at: now,
            updated_at: now
        };

        try {
            // Mark serialized units as Rented
            for (const item of cart) {
                if (!item.is_addon) {
                    const liveEq = await getByKey('equipment', item.equipment_db_id);
                    liveEq.status = 'Rented';
                    liveEq.updated_at = now;
                    await putRecord('equipment', liveEq);
                }
            }
            rental.id = await addRecord('rentals', rental);
            await logAudit({
                user,
                action: 'Create Rental',
                entityType: 'rental',
                entityId: rental.rental_id,
                details: `${rental.customer_name} · ${cart.length} item(s) · ${formatINR(rental.grand_total)} (Dep: ${formatINR(rental.security_deposit)})`
            });
            notifyCriticalWrite('rental_created');
            modal.close();
            toast(`Rental ${rental.rental_id} created!`, 'success');
            if (onSaved) onSaved();
            openRentalDetailModal(rental, { user, onChanged: onSaved });
        } catch (ex) {
            err.textContent = ex.message || 'Failed to save rental.';
            err.classList.remove('hidden');
        }
    });

    // Init dropdowns and summary
    refreshEqDropdown();
    updateEndDate();
}

async function openRentalDetailModal(rental, { user, onChanged }) {
    const customer = await getCustomerDecryptedByCustomerId(rental.customer_id, false);
    const totalPayable = Number(rental.grand_total || 0) + Number(rental.security_deposit || 0);
    const balance = Math.max(0, totalPayable - Number(rental.amount_paid || 0));

    const modal = openModal({
        title: `Rental ${rental.rental_id}`,
        subtitle: `${rental.invoice_no || 'No invoice #'} · ${rental.customer_name}`,
        size: 'lg',
        body: `
            <div class="detail-grid">
                <div><div class="detail-label">Status</div><div>${statusBadge(rental.status)}</div></div>
                <div><div class="detail-label">Period</div><div>${esc(rental.rental_period)} (${rental.duration})</div></div>
                <div><div class="detail-label">Start → Due</div><div class="tabular">${formatDate(rental.start_date)} → <strong>${formatDate(rental.end_date)}</strong></div></div>
                <div><div class="detail-label">Supply Type</div><div>${esc(rental.supply_type || 'INTRA-STATE')}</div></div>
                <div><div class="detail-label">Invoice Grand Total</div><div class="tabular"><strong>${formatINR(rental.grand_total)}</strong></div></div>
                <div><div class="detail-label">Security Deposit (Held)</div><div class="tabular text-teal"><strong>${formatINR(rental.security_deposit || 0)}</strong></div></div>
                <div><div class="detail-label">Amount Paid (${esc(rental.payment_mode || '—')})</div><div class="tabular">${formatINR(rental.amount_paid || 0)} · ${esc(rental.payment_status || 'Pending')}</div></div>
                <div><div class="detail-label">Balance Due</div><div class="tabular"><strong>${formatINR(balance)}</strong></div></div>
            </div>

            <div class="form-section-title mt-4">Items (${(rental.rental_items || []).length})</div>
            <div class="table-wrap">
                <table class="ms-table">
                    <thead><tr><th>Description</th><th>Serial / ID</th><th>HSN/SAC</th><th class="text-right">Rate</th><th class="text-right">Subtotal</th></tr></thead>
                    <tbody>
                        ${(rental.rental_items || []).map(it => `
                            <tr>
                                <td><strong>${esc(it.equipment_name)}</strong></td>
                                <td class="mono text-xs">${esc(it.serial_number || '—')}</td>
                                <td class="mono text-xs">${esc(it.hsn_sac || '9973')}</td>
                                <td class="text-right tabular">${formatINR(it.rental_rate)}</td>
                                <td class="text-right tabular"><strong>${formatINR(it.subtotal)}</strong></td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            </div>

            ${rental.return_settlement ? `
                <div class="inline-alert inline-alert-success mt-4">
                    <div><strong>Returned on ${formatDate(rental.actual_return_date)}</strong> — Condition: ${esc(rental.return_condition || 'Good')}</div>
                    <div class="text-sm mt-1">
                        Deductions: ${formatINR(rental.return_settlement.total_deductions)} ·
                        ${rental.return_settlement.refund_to_customer > 0
                            ? `Refunded to customer: <strong>${formatINR(rental.return_settlement.refund_to_customer)}</strong>`
                            : `Additional due collected: <strong>${formatINR(rental.return_settlement.additional_due_from_customer)}</strong>`}
                    </div>
                </div>
            ` : ''}

            <div class="action-row mt-4">
                <button type="button" class="btn btn-primary btn-sm" id="detInvBtn">${icon('reports', 15)} Tax Invoice PDF (UPI QR)</button>
                <button type="button" class="btn btn-outline btn-sm" id="detDcBtn">${icon('truck', 15)} Delivery Challan PDF</button>
                <button type="button" class="btn btn-outline btn-sm" id="detQtBtn">${icon('download', 15)} Quotation PDF</button>
                ${customer?.phone ? `<a href="${buildWhatsAppURL(customer.phone, `Hello ${rental.customer_name}, regarding your Medisolle rental ${rental.rental_id}. Total: ${formatINR(rental.grand_total)}, Deposit: ${formatINR(rental.security_deposit)}. Helpline: +91 9820141131.`)}" target="_blank" rel="noopener" class="btn btn-whatsapp btn-sm">${icon('whatsapp', 15)} WhatsApp</a>` : ''}
            </div>
        `,
        footer: `
            <button type="button" class="btn btn-outline" data-dismiss-modal>Close</button>
            ${rental.status === 'Active' ? `<button type="button" class="btn btn-teal" id="detReturnBtn">${icon('returnIcon', 15)} Process Return</button>` : ''}
        `
    });

    modal.el.querySelector('#detInvBtn').addEventListener('click', () => downloadRentalPDF(rental, 'INVOICE', user));
    modal.el.querySelector('#detDcBtn').addEventListener('click', () => downloadRentalPDF(rental, 'CHALLAN', user));
    modal.el.querySelector('#detQtBtn').addEventListener('click', () => downloadRentalPDF(rental, 'QUOTATION', user));
    modal.el.querySelector('#detReturnBtn')?.addEventListener('click', () => {
        modal.close();
        openReturnModal(rental, { user, onDone: onChanged });
    });
}

/**
 * Return Check-in & Deposit Settlement Reconciliation Modal
 * Automatically routes returned serialized assets to 'Maintenance' with pending Sanitization Checklist.
 */
export async function openReturnModal(rental, { user, onDone }) {
    const overdueDaysDefault = Math.max(0, daysBetween(rental.end_date, todayISO()));
    const shop = await getShopSettings();
    const dailyApprox = rental.rental_period === 'Monthly'
        ? round2((rental.equipment_total || 0) / 30)
        : rental.rental_period === 'Weekly'
            ? round2((rental.equipment_total || 0) / 7)
            : round2((rental.equipment_total || 0) / Math.max(1, rental.duration || 1));
    const defaultLateFee = round2(dailyApprox * (Number(shop.late_fee_multiplier) || 1.0));

    const modal = openModal({
        title: `Process Return — ${rental.rental_id}`,
        subtitle: `${rental.customer_name} · Returned items are automatically routed to BME Sanitization before becoming Available.`,
        size: 'lg',
        body: `
            <div class="form-grid-3">
                <div class="form-group">
                    <label class="form-label">Actual Return Date *</label>
                    <input type="date" id="retDate" class="form-control" value="${todayISO()}" />
                </div>
                <div class="form-group">
                    <label class="form-label">Condition on Return</label>
                    <select id="retCondition" class="form-control">
                        <option value="Good">Good — Normal Wear</option>
                        <option value="Minor Wear">Minor Wear / Needs Cleaning</option>
                        <option value="Damaged">Damaged — Repair Required</option>
                        <option value="Missing Accessory">Missing Accessory / Part</option>
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">Late Days (auto)</label>
                    <input type="number" id="retLateDays" class="form-control tabular" min="0" value="${overdueDaysDefault}" />
                </div>
            </div>
            <div class="form-grid-3">
                <div class="form-group">
                    <label class="form-label">Late Fee / Day (₹)</label>
                    <input type="number" id="retLateRate" class="form-control tabular" min="0" step="0.01" value="${defaultLateFee}" />
                </div>
                <div class="form-group">
                    <label class="form-label">Damage / Missing Deduction (₹)</label>
                    <input type="number" id="retDamage" class="form-control tabular" min="0" step="0.01" value="0" />
                </div>
                <div class="form-group">
                    <label class="form-label">Extra / Consumables Charge (₹)</label>
                    <input type="number" id="retExtra" class="form-control tabular" min="0" step="0.01" value="0" />
                </div>
            </div>
            <div class="form-grid-2">
                <div class="form-group">
                    <label class="form-label">Settlement Mode</label>
                    <select id="retPayMode" class="form-control">
                        ${PAYMENT_MODES.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('')}
                    </select>
                </div>
                <div class="form-group">
                    <label class="form-label">Return Notes / Technician Remark</label>
                    <input type="text" id="retNotes" class="form-control" placeholder="e.g. Tubing discarded, humidifier jar intact" />
                </div>
            </div>

            <div class="summary-panel mt-3" id="retSummaryBox"></div>
        `,
        footer: `
            <button type="button" class="btn btn-outline" data-dismiss-modal>Cancel</button>
            <button type="button" class="btn btn-teal" id="confirmReturnBtn">${icon('checkCircle', 16)} Confirm Return &amp; Queue Sanitization</button>
        `
    });

    let settlement = null;
    const recalc = () => {
        settlement = calculateReturnSettlement({
            grandTotal: rental.grand_total,
            amountPaid: rental.amount_paid,
            securityDeposit: rental.security_deposit,
            lateDays: modal.el.querySelector('#retLateDays').value,
            lateFeePerDay: modal.el.querySelector('#retLateRate').value,
            damageDeduction: modal.el.querySelector('#retDamage').value,
            extraCharges: modal.el.querySelector('#retExtra').value
        });
        modal.el.querySelector('#retSummaryBox').innerHTML = `
            <h4 class="summary-title">Deposit Reconciliation</h4>
            <div class="sum-row"><span>Security Deposit Held</span><strong class="tabular text-teal">${formatINR(settlement.deposit_held)}</strong></div>
            <div class="sum-row"><span>− Unpaid Rental Balance</span><span class="tabular">${formatINR(settlement.unpaid_rental_balance)}</span></div>
            <div class="sum-row"><span>− Late Fee (${settlement.late_days}d × ${formatINR(settlement.late_fee_per_day)})</span><span class="tabular">${formatINR(settlement.late_fee)}</span></div>
            <div class="sum-row"><span>− Damage / Extra Deductions</span><span class="tabular">${formatINR(settlement.damage_deduction + settlement.extra_charges)}</span></div>
            <div class="sum-row sum-grand">
                <span>${settlement.net_settlement >= 0 ? 'Net Refund to Customer' : 'Additional Balance Due'}</span>
                <span class="tabular">${formatINR(Math.abs(settlement.net_settlement))}</span>
            </div>
        `;
    };

    modal.el.querySelector('#retDate').addEventListener('change', (e) => {
        modal.el.querySelector('#retLateDays').value = Math.max(0, daysBetween(rental.end_date, e.target.value));
        recalc();
    });
    ['#retLateDays', '#retLateRate', '#retDamage', '#retExtra'].forEach(sel => {
        modal.el.querySelector(sel).addEventListener('input', recalc);
    });
    recalc();

    modal.el.querySelector('#confirmReturnBtn').addEventListener('click', async () => {
        const now = new Date().toISOString();
        const returnDate = modal.el.querySelector('#retDate').value || todayISO();
        const condition = modal.el.querySelector('#retCondition').value;
        const notes = modal.el.querySelector('#retNotes').value.trim();

        const updatedRental = {
            ...rental,
            status: 'Returned',
            actual_return_date: returnDate,
            return_condition: condition,
            return_notes: notes,
            return_settlement: settlement,
            settlement_mode: modal.el.querySelector('#retPayMode').value,
            payment_status: 'Settled',
            amount_paid: round2(Number(rental.grand_total) + settlement.late_fee + settlement.damage_deduction + settlement.extra_charges),
            returned_by: user.username,
            updated_at: now
        };
        await putRecord('rentals', updatedRental);

        // Route every returned serialized equipment item to 'Maintenance' + auto-create Sanitization task
        const allLogs = await getAll('maintenance_logs');
        const logIds = new Set(allLogs.map(m => m.log_id));
        const allEq = await getAll('equipment');
        let queuedCount = 0;

        for (const item of rental.rental_items || []) {
            if (item.is_addon) continue;
            const eq = allEq.find(e => e.equipment_id === item.equipment_id || e.id === item.equipment_db_id);
            if (!eq) continue;

            eq.status = 'Maintenance';
            eq.updated_at = now;
            await putRecord('equipment', eq);

            const checklist = {};
            SANITIZATION_CHECKLIST_ITEMS.forEach(ci => { checklist[ci.key] = false; });

            await addRecord('maintenance_logs', {
                log_id: generateMaintenanceLogId(logIds),
                equipment_db_id: eq.id,
                equipment_id: eq.equipment_id,
                equipment_name: eq.equipment_name,
                serial_number: eq.serial_number,
                category: eq.category,
                rental_id: rental.rental_id,
                type: 'Sanitization',
                status: 'Pending',
                return_condition: condition,
                checklist,
                cost: 0,
                notes: notes || `Post-return sanitization from ${rental.rental_id}`,
                logged_by: user.username,
                signed_off_by: null,
                signed_off_at: null,
                created_at: now,
                updated_at: now
            });
            queuedCount++;
        }

        await logAudit({
            user,
            action: 'Process Return',
            entityType: 'rental',
            entityId: rental.rental_id,
            details: `Returned (${condition}). Refund: ${formatINR(settlement.refund_to_customer)}, Due: ${formatINR(settlement.additional_due_from_customer)}. Queued ${queuedCount} asset(s) for sanitization.`
        });
        notifyCriticalWrite('rental_returned');
        modal.close();
        toast(`Return completed! ${queuedCount} unit(s) routed to BME Sanitization queue.`, 'success');
        if (onDone) onDone();
    });
}

async function deleteRentalSafe(rental, user, reload) {
    if (!hasPermission(user, 'rentals:delete')) {
        toast('Only Administrators can delete rental records.', 'error');
        return;
    }
    const ok = await confirmDialog({
        title: 'Delete Rental Record?',
        message: rental.status === 'Active'
            ? `Delete active rental ${rental.rental_id}? Its serialized equipment will be restored to Available.`
            : `Permanently delete rental record ${rental.rental_id}?`,
        confirmText: 'Delete',
        variant: 'danger'
    });
    if (!ok) return;

    if (rental.status === 'Active') {
        const allEq = await getAll('equipment');
        for (const item of rental.rental_items || []) {
            if (item.is_addon) continue;
            const eq = allEq.find(e => e.equipment_id === item.equipment_id);
            if (eq && eq.status === 'Rented') {
                eq.status = 'Available';
                await putRecord('equipment', eq);
            }
        }
    }
    await deleteRecord('rentals', rental.id);
    await logAudit({ user, action: 'Delete Rental', entityType: 'rental', entityId: rental.rental_id, details: rental.customer_name });
    notifyCriticalWrite('rental_deleted');
    toast('Rental deleted.', 'success');
    reload();
}

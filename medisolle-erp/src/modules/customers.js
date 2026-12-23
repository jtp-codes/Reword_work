/**
 * Customer CRM & Encrypted Local KYC Vault
 * - Mandatory 10-digit Indian mobile validation (normalized + duplicate phone_hash check)
 * - AES-256 encrypted PII in IndexedDB (phone, alt_phone, email, address, KYC Base64 attachments)
 * - Local KYC photo compression via <canvas> & PDF support (<=2MB)
 * - 1-click Google Maps navigation & WhatsApp chat deep links
 * - Blocks deleting customers with active rentals
 */

import {
    addRecord,
    deleteRecord,
    encryptCustomerRecord,
    getAll,
    getAllCustomersDecrypted,
    getCustomerDecryptedByCustomerId,
    logAudit,
    notifyCriticalWrite,
    putRecord
} from '../db/indexeddb.js';
import { CUSTOMER_TYPES, INDIAN_STATES } from '../utils/config.js';
import { sha256 } from '../utils/crypto.js';
import {
    buildMapsURL,
    buildWhatsAppURL,
    esc,
    formatDate,
    generateCustomerId,
    isValidGSTIN,
    isValidIndianMobile,
    normalizeIndianPhone
} from '../utils/formatters.js';
import { icon } from '../utils/icons.js';
import {
    compressImageToDataURL,
    confirmDialog,
    debounce,
    emptyState,
    openModal,
    readFileAsDataURL,
    statusBadge,
    toast
} from '../utils/ui.js';
import { hasPermission } from './auth.js';

export async function renderCustomers(container, { user, reload }) {
    const canDelete = hasPermission(user, 'customers:delete');
    const [customers, rentals] = await Promise.all([
        getAllCustomersDecrypted(false),
        getAll('rentals')
    ]);

    const activeCountByCust = {};
    rentals.filter(r => r.status === 'Active').forEach(r => {
        activeCountByCust[r.customer_id] = (activeCountByCust[r.customer_id] || 0) + 1;
    });

    container.innerHTML = `
        <div class="page-head">
            <div>
                <h2 class="page-title">Customer CRM &amp; KYC Vault</h2>
                <p class="page-subtitle">All phone numbers, addresses, ID proofs &amp; prescriptions are AES-256 encrypted strictly inside this browser</p>
            </div>
            <div class="page-actions">
                <button type="button" class="btn btn-primary btn-sm" id="addCustBtn">${icon('userPlus', 16)} Add Customer</button>
            </div>
        </div>

        <div class="ms-card">
            <div class="filter-bar">
                <div class="search-box">
                    ${icon('search', 16)}
                    <input type="text" id="custSearchInput" class="form-control" placeholder="Search by name, 10-digit phone, ID, city, or GSTIN..." />
                </div>
                <select id="custTypeFilter" class="form-control filter-select">
                    <option value="">All Types</option>
                    ${CUSTOMER_TYPES.map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join('')}
                </select>
                <select id="custStatusFilter" class="form-control filter-select">
                    <option value="">All Status</option>
                    <option value="Active">Active</option>
                    <option value="Inactive">Inactive</option>
                </select>
            </div>
            <div id="custTableWrap"></div>
        </div>
    `;

    const draw = () => {
        const q = (container.querySelector('#custSearchInput').value || '').toLowerCase().trim();
        const typeFilter = container.querySelector('#custTypeFilter').value;
        const statusFilter = container.querySelector('#custStatusFilter').value;

        const filtered = customers.filter(c => {
            if (typeFilter && c.customer_type !== typeFilter) return false;
            if (statusFilter && c.status !== statusFilter) return false;
            if (q) {
                const hay = `${c.customer_id} ${c.customer_name} ${c.phone} ${c.city || ''} ${c.gstin || ''} ${c.contact_person || ''}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });

        const wrap = container.querySelector('#custTableWrap');
        if (filtered.length === 0) {
            wrap.innerHTML = emptyState(
                'customers',
                customers.length === 0 ? 'No customers yet' : 'No matching customers',
                customers.length === 0 ? 'Add a customer with local KYC upload or import your paper register.' : 'Try clearing search filters.',
                customers.length === 0 ? `<button type="button" class="btn btn-primary btn-sm" id="emptyAddCust">${icon('userPlus', 15)} Add Customer</button>` : ''
            );
            wrap.querySelector('#emptyAddCust')?.addEventListener('click', () =>
                openCustomerModal(null, { user, onSaved: () => renderCustomers(container, { user, reload }) })
            );
            return;
        }

        wrap.innerHTML = `
            <div class="table-wrap">
                <table class="ms-table">
                    <thead>
                        <tr>
                            <th>Customer ID</th>
                            <th>Name / Type</th>
                            <th>Mobile (Decrypted Local)</th>
                            <th>City / State</th>
                            <th>KYC Files</th>
                            <th>Active Rentals</th>
                            <th class="text-right">Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${filtered.map(c => {
                            const kycCount = (c.kyc_attachments || []).length;
                            const actCnt = activeCountByCust[c.customer_id] || 0;
                            const fullAddr = [c.address, c.city, c.state, c.pincode].filter(Boolean).join(', ');
                            return `
                                <tr>
                                    <td><strong class="mono">${esc(c.customer_id)}</strong><div class="muted text-xs">${icon('lock', 10)} AES-256</div></td>
                                    <td>
                                        <strong>${esc(c.customer_name)}</strong>
                                        <div class="muted text-xs">${esc(c.customer_type || 'Individual / Home Care')}${c.gstin ? ' · GST: ' + esc(c.gstin) : ''}</div>
                                    </td>
                                    <td class="tabular">
                                        ${esc(c.phone)}
                                        <div class="quick-links-inline">
                                            <a href="tel:+91${esc(normalizeIndianPhone(c.phone))}" class="mini-link" title="Call">${icon('phone', 11)} Call</a>
                                            <a href="${buildWhatsAppURL(c.phone, `Hello ${c.customer_name}, greetings from Medisolle (+91 9820141131).`)}" target="_blank" rel="noopener" class="mini-link mini-wa" title="WhatsApp">${icon('whatsapp', 11)} WA</a>
                                        </div>
                                    </td>
                                    <td>
                                        ${esc(c.city || '—')} <span class="muted text-xs">${esc(c.state || '')}</span>
                                        ${fullAddr ? `<div><a href="${buildMapsURL(fullAddr)}" target="_blank" rel="noopener" class="mini-link">${icon('mapPin', 11)} Maps</a></div>` : ''}
                                    </td>
                                    <td>
                                        <button type="button" class="btn btn-outline btn-xs" data-kyc="${c.customer_id}">
                                            ${icon('paperclip', 13)} ${kycCount} file${kycCount === 1 ? '' : 's'}
                                        </button>
                                    </td>
                                    <td>${actCnt > 0 ? `<span class="badge badge-rented">${actCnt} active</span>` : statusBadge(c.status)}</td>
                                    <td class="text-right">
                                        <div class="action-group">
                                            <button type="button" class="icon-btn" title="View / KYC Vault" data-kyc="${c.customer_id}">${icon('eye', 15)}</button>
                                            <button type="button" class="icon-btn" title="Edit Customer" data-edit="${c.id}">${icon('edit', 15)}</button>
                                            ${canDelete ? `<button type="button" class="icon-btn icon-btn-danger" title="Delete Customer" data-del="${c.id}">${icon('trash', 15)}</button>` : ''}
                                        </div>
                                    </td>
                                </tr>
                            `;
                        }).join('')}
                    </tbody>
                </table>
            </div>
        `;

        wrap.querySelectorAll('[data-kyc]').forEach(btn => {
            btn.addEventListener('click', () => openCustomerDetailModal(btn.dataset.kyc, { user, onChanged: () => renderCustomers(container, { user, reload }) }));
        });
        wrap.querySelectorAll('[data-edit]').forEach(btn => {
            btn.addEventListener('click', () => {
                const c = customers.find(x => x.id === Number(btn.dataset.edit));
                if (c) openCustomerModal(c, { user, onSaved: () => renderCustomers(container, { user, reload }) });
            });
        });
        wrap.querySelectorAll('[data-del]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const c = customers.find(x => x.id === Number(btn.dataset.del));
                if (c) await deleteCustomerSafe(c, user, () => renderCustomers(container, { user, reload }));
            });
        });
    };

    container.querySelector('#addCustBtn').addEventListener('click', () =>
        openCustomerModal(null, { user, onSaved: () => renderCustomers(container, { user, reload }) })
    );
    container.querySelector('#custSearchInput').addEventListener('input', debounce(draw, 120));
    container.querySelector('#custTypeFilter').addEventListener('change', draw);
    container.querySelector('#custStatusFilter').addEventListener('change', draw);
    draw();
}

export async function openCustomerModal(existing, { user, onSaved }) {
    const isEdit = Boolean(existing);
    const fullExisting = isEdit ? await getCustomerDecryptedByCustomerId(existing.customer_id, true) : null;
    let stagedAttachments = fullExisting ? [...(fullExisting.kyc_attachments || [])] : [];

    const stateOpts = INDIAN_STATES.map(s =>
        `<option value="${esc(s.name)}" data-code="${s.code}" ${(fullExisting?.state || 'Maharashtra') === s.name ? 'selected' : ''}>${esc(s.name)} (${s.code})</option>`
    ).join('');

    const modal = openModal({
        title: isEdit ? `Edit Customer — ${fullExisting.customer_id}` : 'Add New Customer',
        subtitle: 'Phone, email, address & uploaded KYC documents are AES-256 encrypted before saving to IndexedDB.',
        size: 'lg',
        body: `
            <form id="custForm">
                <div class="form-grid-2">
                    <div class="form-group">
                        <label class="form-label">Customer / Patient / Hospital Name *</label>
                        <input type="text" id="cName" class="form-control" value="${esc(fullExisting?.customer_name || '')}" required />
                    </div>
                    <div class="form-group">
                        <label class="form-label">Customer Type</label>
                        <select id="cType" class="form-control">
                            ${CUSTOMER_TYPES.map(t => `<option value="${esc(t)}" ${fullExisting?.customer_type === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
                        </select>
                    </div>
                </div>
                <div class="form-grid-3">
                    <div class="form-group">
                        <label class="form-label">Mobile Number * (10 digits)</label>
                        <input type="tel" id="cPhone" class="form-control tabular" maxlength="13" placeholder="98XXXXXXXX" value="${esc(fullExisting?.phone || '')}" required />
                    </div>
                    <div class="form-group">
                        <label class="form-label">Alternate Phone</label>
                        <input type="tel" id="cAltPhone" class="form-control tabular" maxlength="13" value="${esc(fullExisting?.alt_phone || '')}" />
                    </div>
                    <div class="form-group">
                        <label class="form-label">Contact Person / Relative</label>
                        <input type="text" id="cContact" class="form-control" value="${esc(fullExisting?.contact_person || '')}" />
                    </div>
                </div>
                <div class="form-grid-2">
                    <div class="form-group">
                        <label class="form-label">Email</label>
                        <input type="email" id="cEmail" class="form-control" value="${esc(fullExisting?.email || '')}" />
                    </div>
                    <div class="form-group">
                        <label class="form-label">Referring Doctor (optional)</label>
                        <input type="text" id="cDoctor" class="form-control" value="${esc(fullExisting?.doctor_name || '')}" />
                    </div>
                </div>
                <div class="form-group">
                    <label class="form-label">Delivery Address (used for Google Maps navigation)</label>
                    <textarea id="cAddress" class="form-control" rows="2" placeholder="Flat / Building / Landmark...">${esc(fullExisting?.address || '')}</textarea>
                </div>
                <div class="form-grid-3">
                    <div class="form-group">
                        <label class="form-label">City</label>
                        <input type="text" id="cCity" class="form-control" value="${esc(fullExisting?.city || 'Thane / Kalyan')}" />
                    </div>
                    <div class="form-group">
                        <label class="form-label">State (for GST split)</label>
                        <select id="cState" class="form-control">${stateOpts}</select>
                    </div>
                    <div class="form-group">
                        <label class="form-label">PIN Code</label>
                        <input type="text" id="cPin" class="form-control tabular" maxlength="6" value="${esc(fullExisting?.pincode || '')}" />
                    </div>
                </div>
                <div class="form-grid-2">
                    <div class="form-group">
                        <label class="form-label">Customer GSTIN (optional — B2B invoices)</label>
                        <input type="text" id="cGstin" class="form-control uppercase" maxlength="15" placeholder="27ABCDE1234F1Z5" value="${esc(fullExisting?.gstin || '')}" />
                    </div>
                    <div class="form-group">
                        <label class="form-label">Status</label>
                        <select id="cStatus" class="form-control">
                            <option value="Active" ${fullExisting?.status !== 'Inactive' ? 'selected' : ''}>Active</option>
                            <option value="Inactive" ${fullExisting?.status === 'Inactive' ? 'selected' : ''}>Inactive</option>
                        </select>
                    </div>
                </div>

                <div class="form-section-title">${icon('paperclip', 14)} Local KYC Vault (ID Proof / Doctor Prescription)</div>
                <div class="kyc-upload-bar">
                    <select id="kycDocType" class="form-control filter-select">
                        <option value="ID Proof (Masked Aadhaar/PAN)">ID Proof (Aadhaar/PAN)</option>
                        <option value="Doctor Prescription">Doctor Prescription</option>
                        <option value="Signed Agreement">Signed Agreement</option>
                        <option value="Other Document">Other Document</option>
                    </select>
                    <label class="btn btn-outline btn-sm file-btn">
                        ${icon('upload', 15)} Attach Photo / PDF
                        <input type="file" id="kycFileInput" accept="image/*,application/pdf" hidden />
                    </label>
                    <span class="muted text-xs">Stored encrypted inside IndexedDB only. Images auto-compressed.</span>
                </div>
                <div id="kycStagedList" class="kyc-list mt-2"></div>

                <div class="form-group mt-3">
                    <label class="form-label">Notes</label>
                    <textarea id="cNotes" class="form-control" rows="2">${esc(fullExisting?.notes || '')}</textarea>
                </div>

                <div id="custErr" class="inline-alert inline-alert-danger hidden"></div>
            </form>
        `,
        footer: `
            <button type="button" class="btn btn-outline" data-dismiss-modal>Cancel</button>
            <button type="button" class="btn btn-primary" id="saveCustBtn">${isEdit ? 'Save Changes' : 'Save Customer'}</button>
        `
    });

    const renderStagedKYC = () => {
        const list = modal.el.querySelector('#kycStagedList');
        if (stagedAttachments.length === 0) {
            list.innerHTML = `<div class="muted text-xs">No KYC documents attached yet.</div>`;
            return;
        }
        const canDelKyc = hasPermission(user, 'customers:kyc_delete') || !isEdit;
        list.innerHTML = stagedAttachments.map((att, idx) => `
            <div class="kyc-chip">
                <span>${icon('paperclip', 13)} <strong>${esc(att.doc_type)}</strong> · ${esc(att.filename)} <span class="muted">(${Math.round((att.size_bytes || 0) / 1024)} KB)</span></span>
                ${canDelKyc ? `<button type="button" class="icon-btn icon-btn-danger" data-rm-kyc="${idx}" title="Remove">${icon('close', 13)}</button>` : ''}
            </div>
        `).join('');
        list.querySelectorAll('[data-rm-kyc]').forEach(btn => {
            btn.addEventListener('click', () => {
                stagedAttachments.splice(Number(btn.dataset.rmKyc), 1);
                renderStagedKYC();
            });
        });
    };
    renderStagedKYC();

    modal.el.querySelector('#kycFileInput').addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const docType = modal.el.querySelector('#kycDocType').value;
        try {
            let dataUrl;
            if (file.type.startsWith('image/')) {
                dataUrl = await compressImageToDataURL(file, 1280, 0.78);
            } else if (file.type === 'application/pdf') {
                if (file.size > 2 * 1024 * 1024) {
                    toast('PDF exceeds 2 MB limit. Please compress it first.', 'error');
                    e.target.value = '';
                    return;
                }
                dataUrl = await readFileAsDataURL(file);
            } else {
                toast('Only images (JPG/PNG/WebP) and PDFs are supported.', 'error');
                e.target.value = '';
                return;
            }
            stagedAttachments.push({
                id: 'KYC-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
                doc_type: docType,
                filename: file.name,
                mime_type: file.type.startsWith('image/') ? 'image/jpeg' : file.type,
                size_bytes: Math.round((dataUrl.length * 3) / 4),
                uploaded_at: new Date().toISOString(),
                uploaded_by: user.username,
                data: dataUrl
            });
            renderStagedKYC();
            toast(`Attached ${file.name} (will be AES-256 encrypted on save).`, 'success');
        } catch (err) {
            toast(err.message || 'Could not process attachment.', 'error');
        }
        e.target.value = '';
    });

    modal.el.querySelector('#saveCustBtn').addEventListener('click', async () => {
        const err = modal.el.querySelector('#custErr');
        err.classList.add('hidden');

        const name = modal.el.querySelector('#cName').value.trim();
        const phone = normalizeIndianPhone(modal.el.querySelector('#cPhone').value);
        const altPhone = normalizeIndianPhone(modal.el.querySelector('#cAltPhone').value);
        const gstin = modal.el.querySelector('#cGstin').value.trim().toUpperCase();
        const stateSel = modal.el.querySelector('#cState');
        const stateName = stateSel.value;
        const stateCode = stateSel.selectedOptions[0]?.dataset.code || '27';

        if (!name) { err.textContent = 'Customer name is required.'; err.classList.remove('hidden'); return; }
        if (!isValidIndianMobile(phone)) {
            err.textContent = 'Enter a valid 10-digit Indian mobile number (starting with 6, 7, 8, or 9).';
            err.classList.remove('hidden'); return;
        }
        if (altPhone && !isValidIndianMobile(altPhone)) {
            err.textContent = 'Alternate phone must be a valid 10-digit Indian mobile number (or leave blank).';
            err.classList.remove('hidden'); return;
        }
        if (!isValidGSTIN(gstin)) {
            err.textContent = 'Invalid GSTIN format (15 characters, e.g. 27ABCDE1234F1Z5).';
            err.classList.remove('hidden'); return;
        }

        const allCust = await getAll('customers');
        const pHash = sha256(phone);
        const dup = allCust.find(c => c.phone_hash === pHash && (!isEdit || c.id !== fullExisting.id));
        if (dup) {
            err.textContent = `A customer with mobile +91 ${phone} already exists: ${dup.customer_name} (${dup.customer_id}).`;
            err.classList.remove('hidden'); return;
        }

        const now = new Date().toISOString();
        const plainObj = {
            customer_name: name,
            customer_type: modal.el.querySelector('#cType').value,
            contact_person: modal.el.querySelector('#cContact').value.trim(),
            phone,
            alt_phone: altPhone,
            email: modal.el.querySelector('#cEmail').value.trim(),
            doctor_name: modal.el.querySelector('#cDoctor').value.trim(),
            address: modal.el.querySelector('#cAddress').value.trim(),
            city: modal.el.querySelector('#cCity').value.trim(),
            state: stateName,
            state_code: stateCode,
            pincode: modal.el.querySelector('#cPin').value.trim(),
            gstin,
            notes: modal.el.querySelector('#cNotes').value.trim(),
            status: modal.el.querySelector('#cStatus').value,
            kyc_attachments: stagedAttachments,
            updated_at: now
        };

        try {
            let savedCust;
            if (isEdit) {
                plainObj.id = fullExisting.id;
                plainObj.customer_id = fullExisting.customer_id;
                plainObj.created_at = fullExisting.created_at;
                const enc = encryptCustomerRecord(plainObj);
                await putRecord('customers', enc);
                savedCust = { ...plainObj };
                await logAudit({ user, action: 'Update Customer', entityType: 'customer', entityId: savedCust.customer_id, details: `${name} (${stagedAttachments.length} KYC files)` });
                toast('Customer updated.', 'success');
            } else {
                const existingIds = new Set(allCust.map(c => c.customer_id));
                plainObj.customer_id = generateCustomerId(existingIds);
                plainObj.created_at = now;
                const enc = encryptCustomerRecord(plainObj);
                enc.id = await addRecord('customers', enc);
                savedCust = { ...plainObj, id: enc.id };
                await logAudit({ user, action: 'Create Customer', entityType: 'customer', entityId: savedCust.customer_id, details: `${name} (${stagedAttachments.length} KYC files)` });
                toast(`Customer ${savedCust.customer_id} saved (AES-256 encrypted).`, 'success');
            }
            notifyCriticalWrite('customer_saved');
            modal.close();
            if (onSaved) onSaved(savedCust);
        } catch (ex) {
            err.textContent = ex.message || 'Failed to save customer.';
            err.classList.remove('hidden');
        }
    });
}

async function openCustomerDetailModal(customerId, { user, onChanged }) {
    const cust = await getCustomerDecryptedByCustomerId(customerId, true);
    if (!cust) { toast('Customer not found.', 'error'); return; }
    const rentals = (await getAll('rentals')).filter(r => r.customer_id === customerId);
    const fullAddr = [cust.address, cust.city, cust.state, cust.pincode].filter(Boolean).join(', ');
    const canDelKyc = hasPermission(user, 'customers:kyc_delete');

    const modal = openModal({
        title: cust.customer_name,
        subtitle: `${cust.customer_id} · ${cust.customer_type || 'Individual / Home Care'} · Decrypted locally`,
        size: 'lg',
        body: `
            <div class="detail-grid">
                <div>
                    <div class="detail-label">Mobile</div>
                    <div class="tabular"><strong>+91 ${esc(cust.phone)}</strong>${cust.alt_phone ? ` / +91 ${esc(cust.alt_phone)}` : ''}</div>
                </div>
                <div>
                    <div class="detail-label">Email</div>
                    <div>${esc(cust.email || '—')}</div>
                </div>
                <div>
                    <div class="detail-label">Contact / Doctor</div>
                    <div>${esc(cust.contact_person || '—')}${cust.doctor_name ? ` · Dr. ${esc(cust.doctor_name)}` : ''}</div>
                </div>
                <div>
                    <div class="detail-label">GSTIN / State</div>
                    <div>${esc(cust.gstin || 'Unregistered')} · ${esc(cust.state || 'Maharashtra')} (${esc(cust.state_code || '27')})</div>
                </div>
                <div class="detail-span-2">
                    <div class="detail-label">Delivery Address</div>
                    <div>${esc(fullAddr || '—')}</div>
                </div>
            </div>

            <div class="action-row mt-3">
                <a href="tel:+91${esc(normalizeIndianPhone(cust.phone))}" class="btn btn-outline btn-xs">${icon('phone', 14)} Call</a>
                <a href="${buildWhatsAppURL(cust.phone, `Hello ${cust.customer_name}, greetings from Medisolle (+91 9820141131).`)}" target="_blank" rel="noopener" class="btn btn-whatsapp btn-xs">${icon('whatsapp', 14)} WhatsApp</a>
                ${fullAddr ? `<a href="${buildMapsURL(fullAddr)}" target="_blank" rel="noopener" class="btn btn-outline btn-xs">${icon('mapPin', 14)} Google Maps Directions</a>` : ''}
            </div>

            <div class="form-section-title mt-4">${icon('paperclip', 14)} Local KYC Vault (${(cust.kyc_attachments || []).length})</div>
            ${(cust.kyc_attachments || []).length === 0 ? `<p class="muted text-sm">No ID proofs or prescriptions attached.</p>` : `
                <div class="kyc-gallery">
                    ${cust.kyc_attachments.map((att, idx) => `
                        <div class="kyc-card">
                            ${att.mime_type?.startsWith('image/')
                                ? `<img src="${att.data}" alt="${esc(att.doc_type)}" class="kyc-thumb" data-preview-idx="${idx}" />`
                                : `<div class="kyc-pdf-tile" data-preview-idx="${idx}">${icon('reports', 28)}<span>PDF</span></div>`
                            }
                            <div class="kyc-card-meta">
                                <strong>${esc(att.doc_type)}</strong>
                                <div class="muted text-xs">${esc(att.filename)}</div>
                                <div class="action-row mt-1">
                                    <a href="${att.data}" download="${esc(att.filename)}" class="btn btn-outline btn-xs">${icon('download', 12)} Save</a>
                                    ${canDelKyc ? `<button type="button" class="btn btn-outline-danger btn-xs" data-del-kyc="${idx}">${icon('trash', 12)}</button>` : ''}
                                </div>
                            </div>
                        </div>
                    `).join('')}
                </div>
            `}

            <div class="form-section-title mt-4">${icon('rentals', 14)} Rental History (${rentals.length})</div>
            ${rentals.length === 0 ? `<p class="muted text-sm">No rentals recorded for this customer yet.</p>` : `
                <div class="table-wrap">
                    <table class="ms-table">
                        <thead><tr><th>Rental ID</th><th>Period</th><th>Start</th><th>Due</th><th>Status</th></tr></thead>
                        <tbody>
                            ${rentals.map(r => `
                                <tr>
                                    <td class="mono"><strong>${esc(r.rental_id)}</strong></td>
                                    <td>${esc(r.rental_period)}</td>
                                    <td class="tabular">${formatDate(r.start_date)}</td>
                                    <td class="tabular">${formatDate(r.end_date)}</td>
                                    <td>${statusBadge(r.status)}</td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                </div>
            `}
        `,
        footer: `
            <button type="button" class="btn btn-outline" data-dismiss-modal>Close</button>
            <button type="button" class="btn btn-primary" id="editFromDetailBtn">${icon('edit', 15)} Edit / Add KYC</button>
        `
    });

    modal.el.querySelector('#editFromDetailBtn').addEventListener('click', () => {
        modal.close();
        openCustomerModal(cust, { user, onSaved: onChanged });
    });

    modal.el.querySelectorAll('[data-preview-idx]').forEach(el => {
        el.addEventListener('click', () => {
            const att = cust.kyc_attachments[Number(el.dataset.previewIdx)];
            if (!att) return;
            openModal({
                title: att.doc_type,
                subtitle: att.filename,
                size: 'lg',
                body: att.mime_type?.startsWith('image/')
                    ? `<img src="${att.data}" alt="${esc(att.doc_type)}" class="kyc-full-preview" />`
                    : `<iframe src="${att.data}" class="kyc-pdf-frame" title="${esc(att.filename)}"></iframe>`,
                footer: `<a href="${att.data}" download="${esc(att.filename)}" class="btn btn-primary btn-sm">${icon('download', 14)} Download</a><button type="button" class="btn btn-outline btn-sm" data-dismiss-modal>Close</button>`
            });
        });
    });

    modal.el.querySelectorAll('[data-del-kyc]').forEach(btn => {
        btn.addEventListener('click', async () => {
            const idx = Number(btn.dataset.delKyc);
            const att = cust.kyc_attachments[idx];
            if (!att) return;
            const ok = await confirmDialog({
                title: 'Delete KYC Document?',
                message: `Remove "${att.filename}" (${att.doc_type}) from ${cust.customer_name}'s vault?`,
                confirmText: 'Delete',
                variant: 'danger'
            });
            if (!ok) return;
            cust.kyc_attachments.splice(idx, 1);
            cust.updated_at = new Date().toISOString();
            await putRecord('customers', encryptCustomerRecord(cust));
            await logAudit({ user, action: 'Delete KYC File', entityType: 'customer', entityId: cust.customer_id, details: att.filename });
            notifyCriticalWrite('kyc_deleted');
            modal.close();
            toast('KYC file deleted.', 'success');
            if (onChanged) onChanged();
            openCustomerDetailModal(customerId, { user, onChanged });
        });
    });
}

async function deleteCustomerSafe(cust, user, reload) {
    if (!hasPermission(user, 'customers:delete')) {
        toast('Only Administrators can delete customer records.', 'error');
        return;
    }
    const rentals = await getAll('rentals');
    const active = rentals.some(r => r.customer_id === cust.customer_id && r.status === 'Active');
    if (active) {
        toast('Cannot delete customer with active rental contracts. Process returns first.', 'error');
        return;
    }
    const ok = await confirmDialog({
        title: 'Delete Customer?',
        message: `Permanently delete ${cust.customer_name} (${cust.customer_id}) and any attached KYC files?`,
        confirmText: 'Delete',
        variant: 'danger'
    });
    if (!ok) return;
    await deleteRecord('customers', cust.id);
    await logAudit({ user, action: 'Delete Customer', entityType: 'customer', entityId: cust.customer_id, details: cust.customer_name });
    notifyCriticalWrite('customer_deleted');
    toast('Customer deleted.', 'success');
    reload();
}

/**
 * Operations Alert Center (72h Due & Overdue) + Zero-Cost WhatsApp wa.me Dispatcher
 * Auto-filters active rentals into:
 *  - Critical Overdue (days < 0)
 *  - Nearing Due within 72 hours (0 <= days <= 3)
 *  - Upcoming (4 <= days <= 7)
 */

import {
    getAll,
    getAllCustomersDecrypted,
    getShopSettings,
    logAudit,
    putRecord
} from '../db/indexeddb.js';
import {
    buildMapsURL,
    buildWhatsAppURL,
    daysUntil,
    esc,
    formatDate,
    formatDateTime,
    formatINR,
    normalizeIndianPhone
} from '../utils/formatters.js';
import { icon } from '../utils/icons.js';
import { emptyState, openModal, toast } from '../utils/ui.js';
import { openReturnModal } from './rentals.js';

export async function renderAlerts(container, { user, reload }) {
    const [rentals, customers, shop] = await Promise.all([
        getAll('rentals'),
        getAllCustomersDecrypted(false),
        getShopSettings()
    ]);

    const custMap = new Map(customers.map(c => [c.customer_id, c]));
    const active = rentals.filter(r => r.status === 'Active');

    const overdue = active
        .map(r => ({ r, days: daysUntil(r.end_date) }))
        .filter(x => x.days !== null && x.days < 0)
        .sort((a, b) => a.days - b.days);

    const due72 = active
        .map(r => ({ r, days: daysUntil(r.end_date) }))
        .filter(x => x.days !== null && x.days >= 0 && x.days <= 3)
        .sort((a, b) => a.days - b.days);

    const upcoming = active
        .map(r => ({ r, days: daysUntil(r.end_date) }))
        .filter(x => x.days !== null && x.days >= 4 && x.days <= 7)
        .sort((a, b) => a.days - b.days);

    const buildMsg = (rental, days) => {
        const items = (rental.rental_items || []).map(i => i.equipment_name).join(', ');
        const statusLine = days < 0
            ? `Your return date (${formatDate(rental.end_date)}) is *overdue by ${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'}*.`
            : days === 0
                ? `Your rental is *due for return today (${formatDate(rental.end_date)})*.`
                : `Your rental is due in *${days} day${days === 1 ? '' : 's'} (${formatDate(rental.end_date)})*.`;

        return (shop.whatsapp_reminder_template || '')
            .replaceAll('{{customer_name}}', rental.customer_name || 'Customer')
            .replaceAll('{{shop_phone}}', shop.phone_primary || '+91 9820141131')
            .replaceAll('{{rental_id}}', rental.rental_id || '')
            .replaceAll('{{items}}', items || 'Medical Equipment')
            .replaceAll('{{due_date}}', formatDate(rental.end_date))
            .replaceAll('{{status_line}}', statusLine);
    };

    const renderAlertTable = (rows, type) => {
        if (rows.length === 0) {
            return emptyState(
                'checkCircle',
                type === 'overdue' ? 'Zero overdue rentals!' : type === 'due72' ? 'No returns due within 72h' : 'No upcoming returns (4–7 days)',
                'Everything in this queue is clear right now.'
            );
        }
        return `
            <div class="table-wrap">
                <table class="ms-table">
                    <thead>
                        <tr>
                            <th>Rental / Equipment</th>
                            <th>Customer &amp; Phone</th>
                            <th>Due Date</th>
                            <th>Status</th>
                            <th>Last Reminder</th>
                            <th class="text-right">Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${rows.map(({ r, days }) => {
                            const cust = custMap.get(r.customer_id);
                            const phone = cust?.phone || '';
                            const fullAddr = cust ? [cust.address, cust.city, cust.state, cust.pincode].filter(Boolean).join(', ') : '';
                            const itemSummary = (r.rental_items || []).map(i => i.equipment_name).join(', ');
                            const badgeCls = days < 0 ? 'badge-overdue' : days <= 3 ? 'badge-due-soon' : 'badge-available';
                            const badgeText = days < 0 ? `${Math.abs(days)}d Overdue` : days === 0 ? 'Due Today' : `In ${days}d`;
                            return `
                                <tr>
                                    <td>
                                        <strong class="mono">${esc(r.rental_id)}</strong>
                                        <div class="text-xs muted">${esc(itemSummary)}</div>
                                    </td>
                                    <td>
                                        <strong>${esc(r.customer_name)}</strong>
                                        <div class="muted text-xs tabular">${phone ? `+91 ${esc(phone)}` : 'No phone on file'}</div>
                                    </td>
                                    <td class="tabular">
                                        <strong>${formatDate(r.end_date)}</strong>
                                        <div class="muted text-xs">Dep: ${formatINR(r.security_deposit || 0, false)}</div>
                                    </td>
                                    <td><span class="badge ${badgeCls}">${esc(badgeText)}</span></td>
                                    <td class="muted text-xs">${r.last_reminder_at ? formatDateTime(r.last_reminder_at) : 'Never'}</td>
                                    <td class="text-right">
                                        <div class="action-group">
                                            ${phone ? `<button type="button" class="btn btn-whatsapp btn-xs" data-wa="${r.id}" data-days="${days}">${icon('whatsapp', 13)} Remind</button>` : ''}
                                            ${phone ? `<a href="tel:+91${esc(normalizeIndianPhone(phone))}" class="icon-btn" title="Call Customer">${icon('phone', 14)}</a>` : ''}
                                            ${fullAddr ? `<a href="${buildMapsURL(fullAddr)}" target="_blank" rel="noopener" class="icon-btn" title="Navigate via Google Maps">${icon('mapPin', 14)}</a>` : ''}
                                            <button type="button" class="icon-btn icon-btn-teal" title="Process Return" data-ret="${r.id}">${icon('returnIcon', 14)}</button>
                                        </div>
                                    </td>
                                </tr>
                            `;
                        }).join('')}
                    </tbody>
                </table>
            </div>
        `;
    };

    container.innerHTML = `
        <div class="page-head">
            <div>
                <h2 class="page-title">Operations Alert Center</h2>
                <p class="page-subtitle">Automated 72-hour &amp; overdue return tracker with zero-cost 1-click WhatsApp reminders (<code>wa.me</code>)</p>
            </div>
            <div class="page-actions">
                <button type="button" class="btn btn-outline btn-sm" id="alertsRefreshBtn">${icon('refresh', 15)} Refresh</button>
            </div>
        </div>

        <div class="kpi-grid kpi-grid-3 mb-4">
            <div class="kpi-card kpi-red">
                <div class="kpi-top"><span class="kpi-label">Critical Overdue</span><span class="kpi-icon">${icon('alertTriangle', 18)}</span></div>
                <div class="kpi-value tabular">${overdue.length}</div>
                <div class="kpi-sub">Past due date (&lt; 0 days)</div>
            </div>
            <div class="kpi-card kpi-amber">
                <div class="kpi-top"><span class="kpi-label">Nearing Due (72h)</span><span class="kpi-icon">${icon('clock', 18)}</span></div>
                <div class="kpi-value tabular">${due72.length}</div>
                <div class="kpi-sub">Due in 0–3 days</div>
            </div>
            <div class="kpi-card kpi-blue">
                <div class="kpi-top"><span class="kpi-label">Upcoming (4–7d)</span><span class="kpi-icon">${icon('rentals', 18)}</span></div>
                <div class="kpi-value tabular">${upcoming.length}</div>
                <div class="kpi-sub">Proactive extension outreach</div>
            </div>
        </div>

        <div class="ms-card mb-4">
            <div class="card-header-row">
                <h4 class="section-title text-danger">${icon('alertTriangle', 16)} Critical Overdue (${overdue.length})</h4>
            </div>
            ${renderAlertTable(overdue, 'overdue')}
        </div>

        <div class="ms-card mb-4">
            <div class="card-header-row">
                <h4 class="section-title text-warning">${icon('clock', 16)} Nearing Due — Next 72 Hours (${due72.length})</h4>
            </div>
            ${renderAlertTable(due72, 'due72')}
        </div>

        <div class="ms-card">
            <div class="card-header-row">
                <h4 class="section-title">${icon('rentals', 16)} Upcoming Returns — 4 to 7 Days (${upcoming.length})</h4>
            </div>
            ${renderAlertTable(upcoming, 'upcoming')}
        </div>
    `;

    container.querySelector('#alertsRefreshBtn').addEventListener('click', () => reload());

    container.querySelectorAll('[data-wa]').forEach(btn => {
        btn.addEventListener('click', () => {
            const rental = active.find(r => r.id === Number(btn.dataset.wa));
            const days = Number(btn.dataset.days);
            const cust = custMap.get(rental?.customer_id);
            if (!rental || !cust?.phone) return;
            const msg = buildMsg(rental, days);

            const modal = openModal({
                title: `WhatsApp Reminder — ${rental.customer_name}`,
                subtitle: `Opens WhatsApp Web/App for +91 ${cust.phone} (zero SMS cost). Edit message if needed before sending.`,
                size: 'md',
                body: `
                    <div class="form-group">
                        <label class="form-label">Reminder Message</label>
                        <textarea id="waText" class="form-control" rows="6">${esc(msg)}</textarea>
                    </div>
                `,
                footer: `
                    <button type="button" class="btn btn-outline" data-dismiss-modal>Cancel</button>
                    <button type="button" class="btn btn-whatsapp" id="waSendBtn">${icon('whatsapp', 15)} Open in WhatsApp</button>
                `
            });

            modal.el.querySelector('#waSendBtn').addEventListener('click', async () => {
                const finalMsg = modal.el.querySelector('#waText').value;
                const url = buildWhatsAppURL(cust.phone, finalMsg);
                window.open(url, '_blank', 'noopener');
                rental.last_reminder_at = new Date().toISOString();
                await putRecord('rentals', rental);
                await logAudit({
                    user,
                    action: 'WhatsApp Reminder',
                    entityType: 'rental',
                    entityId: rental.rental_id,
                    details: `Opened wa.me reminder for ${rental.customer_name}`
                });
                modal.close();
                toast('WhatsApp reminder launched & timestamp logged.', 'success');
                reload();
            });
        });
    });

    container.querySelectorAll('[data-ret]').forEach(btn => {
        btn.addEventListener('click', () => {
            const rental = active.find(r => r.id === Number(btn.dataset.ret));
            if (rental) openReturnModal(rental, { user, onDone: reload });
        });
    });
}

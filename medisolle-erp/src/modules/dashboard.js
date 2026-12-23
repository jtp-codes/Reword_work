/**
 * Executive Dashboard (Admin) & Counter Overview (Employee)
 * - Live INR KPIs (financial revenue/profit strictly restricted to Admin)
 * - Interactive Chart.js Graphs (Admin only):
 *     1. Revenue vs. Maintenance/Net Margin by Category (Grouped Bar)
 *     2. Fleet Utilization Breakdown (Doughnut)
 *     3. Asset ROI / Payback Tracker (% of acquisition cost recovered)
 */

import { getAll } from '../db/indexeddb.js';
import { daysUntil, esc, formatDate, formatINR, round2 } from '../utils/formatters.js';
import { icon } from '../utils/icons.js';
import { emptyState, getTheme, statusBadge } from '../utils/ui.js';
import { hasPermission } from './auth.js';

let activeCharts = [];

function destroyCharts() {
    activeCharts.forEach(ch => {
        try { ch.destroy(); } catch {}
    });
    activeCharts = [];
}

export async function renderDashboard(container, { user, navigate, actions }) {
    destroyCharts();

    const showFinancials = hasPermission(user, 'dashboard:financials');
    const [equipment, customers, rentals, maintLogs] = await Promise.all([
        getAll('equipment'),
        getAll('customers'),
        getAll('rentals'),
        getAll('maintenance_logs')
    ]);

    const activeRentals = rentals.filter(r => r.status === 'Active');
    const availableStock = equipment.filter(e => e.status === 'Available').length;
    const rentedCount = equipment.filter(e => e.status === 'Rented').length;
    const maintCount = equipment.filter(e => e.status === 'Maintenance').length;
    const pendingSanit = maintLogs.filter(m => m.type === 'Sanitization' && m.status === 'Pending').length;

    const now = new Date();
    const thisMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const monthlyRevenue = rentals
        .filter(r => String(r.start_date || r.created_at || '').startsWith(thisMonthKey))
        .reduce((sum, r) => sum + (Number(r.grand_total) || 0), 0);

    const depositsHeld = activeRentals.reduce((sum, r) => sum + (Number(r.security_deposit) || 0), 0);

    const nearingDue = activeRentals.filter(r => {
        const d = daysUntil(r.end_date);
        return d !== null && d >= 0 && d <= 3;
    });
    const overdue = activeRentals.filter(r => {
        const d = daysUntil(r.end_date);
        return d !== null && d < 0;
    });

    const isEmpty = equipment.length === 0 && customers.length === 0 && rentals.length === 0;

    // KPI Grid
    const kpiCards = [
        {
            label: 'Active Rentals',
            value: String(activeRentals.length),
            sub: `${rentedCount} unit${rentedCount === 1 ? '' : 's'} deployed`,
            icon: 'rentals',
            tone: 'blue',
            page: 'rentals'
        },
        {
            label: 'Available Stock',
            value: String(availableStock),
            sub: `of ${equipment.length} total assets`,
            icon: 'box',
            tone: 'teal',
            page: 'equipment'
        },
        showFinancials
            ? {
                label: 'Monthly Revenue',
                value: formatINR(monthlyRevenue, false),
                sub: `${now.toLocaleString('en-IN', { month: 'long', year: 'numeric' })} (excl. deposit)`,
                icon: 'rupee',
                tone: 'green',
                page: 'reports'
            }
            : {
                label: 'Pending Sanitization',
                value: String(pendingSanit),
                sub: `${maintCount} unit${maintCount === 1 ? '' : 's'} in BME queue`,
                icon: 'maintenance',
                tone: pendingSanit > 0 ? 'amber' : 'green',
                page: 'maintenance'
            },
        {
            label: 'Refundable Deposits Held',
            value: formatINR(depositsHeld, false),
            sub: 'Isolated liability (non-taxable)',
            icon: 'shield',
            tone: 'indigo',
            page: 'rentals'
        },
        {
            label: 'Nearing Due (72h)',
            value: String(nearingDue.length),
            sub: 'Due within 0–3 days',
            icon: 'clock',
            tone: nearingDue.length > 0 ? 'amber' : 'slate',
            page: 'alerts'
        },
        {
            label: 'Critical Overdue',
            value: String(overdue.length),
            sub: overdue.length > 0 ? 'Action required now' : 'All returns on schedule',
            icon: 'alertTriangle',
            tone: overdue.length > 0 ? 'red' : 'green',
            page: 'alerts'
        }
    ];

    container.innerHTML = `
        <div class="page-head">
            <div>
                <h2 class="page-title">${showFinancials ? 'Executive Dashboard' : 'Counter Overview'}</h2>
                <p class="page-subtitle">Welcome back, ${esc(user.full_name)} · Real-time local snapshot from your device database</p>
            </div>
            <div class="page-actions">
                <button type="button" class="btn btn-outline btn-sm" id="dashScanBtn">${icon('scan', 16)} Scan QR</button>
                <button type="button" class="btn btn-primary btn-sm" id="dashNewRentalBtn">${icon('plus', 16)} New Rental</button>
            </div>
        </div>

        ${isEmpty ? `
            <div class="ms-card onboarding-banner mb-4">
                <div class="onboarding-body">
                    <div class="onboarding-badge">${icon('database', 20)}</div>
                    <div>
                        <h4>Clean Production Database Ready</h4>
                        <p>Zero fake customers or rentals were loaded. Start by importing your paper register (<code>.xlsx</code> / <code>.csv</code>), adding your first equipment unit, or creating a customer profile.</p>
                    </div>
                </div>
                <div class="onboarding-actions">
                    ${hasPermission(user, 'import:excel') ? `<button type="button" class="btn btn-primary btn-sm" id="dashImportBtn">${icon('fileSpreadsheet', 16)} Import Excel Register</button>` : ''}
                    ${hasPermission(user, 'equipment:create') ? `<button type="button" class="btn btn-outline btn-sm" id="dashAddEqBtn">${icon('plus', 16)} Add Equipment</button>` : ''}
                    <button type="button" class="btn btn-outline btn-sm" id="dashAddCustBtn">${icon('userPlus', 16)} Add Customer</button>
                </div>
            </div>
        ` : ''}

        <div class="kpi-grid">
            ${kpiCards.map(k => `
                <button type="button" class="kpi-card kpi-${k.tone}" data-goto="${k.page}">
                    <div class="kpi-top">
                        <span class="kpi-label">${esc(k.label)}</span>
                        <span class="kpi-icon">${icon(k.icon, 18)}</span>
                    </div>
                    <div class="kpi-value tabular">${esc(k.value)}</div>
                    <div class="kpi-sub">${esc(k.sub)}</div>
                </button>
            `).join('')}
        </div>

        ${showFinancials ? `
            <div class="charts-grid mt-4">
                <div class="ms-card chart-card chart-span-2">
                    <div class="card-header-row">
                        <div>
                            <h4 class="section-title">Revenue vs. Net Margin by Category</h4>
                            <p class="section-sub">Based on recorded rental revenue (excl. deposit) minus logged maintenance expenses</p>
                        </div>
                    </div>
                    <div class="chart-box"><canvas id="chartRevProfit"></canvas></div>
                </div>

                <div class="ms-card chart-card">
                    <div class="card-header-row">
                        <div>
                            <h4 class="section-title">Fleet Utilization</h4>
                            <p class="section-sub">${equipment.length} total serialized asset${equipment.length === 1 ? '' : 's'}</p>
                        </div>
                    </div>
                    <div class="chart-box chart-box-donut"><canvas id="chartUtilization"></canvas></div>
                </div>

                <div class="ms-card chart-card chart-span-3">
                    <div class="card-header-row">
                        <div>
                            <h4 class="section-title">Asset ROI / Payback Tracker</h4>
                            <p class="section-sub">Percentage of acquisition cost recovered via cumulative rental revenue (assets with acquisition cost logged)</p>
                        </div>
                    </div>
                    <div class="chart-box chart-box-roi"><canvas id="chartROI"></canvas></div>
                </div>
            </div>
        ` : `
            <div class="split-grid mt-4">
                <div class="ms-card">
                    <div class="card-header-row">
                        <h4 class="section-title">${icon('alertTriangle', 16)} Urgent Returns &amp; 72h Due</h4>
                        <button type="button" class="btn btn-outline btn-xs" data-goto="alerts">Open Alert Center</button>
                    </div>
                    ${renderUrgentMiniTable([...overdue, ...nearingDue].slice(0, 6))}
                </div>
                <div class="ms-card">
                    <div class="card-header-row">
                        <h4 class="section-title">${icon('maintenance', 16)} Sanitization Queue</h4>
                        <button type="button" class="btn btn-outline btn-xs" data-goto="maintenance">Open BME Hub</button>
                    </div>
                    ${renderPendingMaintList(maintLogs.filter(m => m.status === 'Pending').slice(0, 6))}
                </div>
            </div>
        `}

        ${showFinancials ? `
            <div class="split-grid mt-4">
                <div class="ms-card">
                    <div class="card-header-row">
                        <h4 class="section-title">${icon('alertTriangle', 16)} Action Needed (Overdue &amp; 72h Due)</h4>
                        <button type="button" class="btn btn-outline btn-xs" data-goto="alerts">View All</button>
                    </div>
                    ${renderUrgentMiniTable([...overdue, ...nearingDue].slice(0, 6))}
                </div>
                <div class="ms-card">
                    <div class="card-header-row">
                        <h4 class="section-title">${icon('rentals', 16)} Recent Rentals</h4>
                        <button type="button" class="btn btn-outline btn-xs" data-goto="rentals">All Rentals</button>
                    </div>
                    ${renderRecentRentals(rentals)}
                </div>
            </div>
        ` : ''}
    `;

    // Wire actions
    container.querySelectorAll('[data-goto]').forEach(el => {
        el.addEventListener('click', () => navigate(el.dataset.goto));
    });
    container.querySelector('#dashScanBtn')?.addEventListener('click', () => actions.openQRScanner?.());
    container.querySelector('#dashNewRentalBtn')?.addEventListener('click', () => {
        navigate('rentals');
        setTimeout(() => actions.openNewRental?.(), 60);
    });
    container.querySelector('#dashImportBtn')?.addEventListener('click', () => actions.openExcelImporter?.());
    container.querySelector('#dashAddEqBtn')?.addEventListener('click', () => {
        navigate('equipment');
        setTimeout(() => actions.openAddEquipment?.(), 60);
    });
    container.querySelector('#dashAddCustBtn')?.addEventListener('click', () => {
        navigate('customers');
        setTimeout(() => actions.openAddCustomer?.(), 60);
    });

    if (showFinancials) {
        renderAdminCharts(equipment, rentals, maintLogs);
    }
}

function renderUrgentMiniTable(items) {
    if (items.length === 0) {
        return emptyState('checkCircle', 'No urgent dues', 'All active rentals are comfortably within their return window.');
    }
    return `
        <div class="table-wrap">
            <table class="ms-table">
                <thead>
                    <tr>
                        <th>Rental</th>
                        <th>Customer</th>
                        <th>Due Date</th>
                        <th>Urgency</th>
                    </tr>
                </thead>
                <tbody>
                    ${items.map(r => {
                        const d = daysUntil(r.end_date);
                        const label = d < 0 ? `${Math.abs(d)}d overdue` : d === 0 ? 'Due Today' : `In ${d}d`;
                        const cls = d < 0 ? 'badge-overdue' : 'badge-due-soon';
                        return `
                            <tr>
                                <td><strong class="mono">${esc(r.rental_id)}</strong></td>
                                <td>${esc(r.customer_name)}</td>
                                <td class="tabular">${formatDate(r.end_date)}</td>
                                <td><span class="badge ${cls}">${esc(label)}</span></td>
                            </tr>
                        `;
                    }).join('')}
                </tbody>
            </table>
        </div>
    `;
}

function renderPendingMaintList(logs) {
    if (logs.length === 0) {
        return emptyState('checkCircle', 'Sanitization Queue Clear', 'No returned assets are waiting for BME sign-off.');
    }
    return `
        <div class="table-wrap">
            <table class="ms-table">
                <thead>
                    <tr>
                        <th>Equipment</th>
                        <th>Type</th>
                        <th>Logged</th>
                        <th>Status</th>
                    </tr>
                </thead>
                <tbody>
                    ${logs.map(m => `
                        <tr>
                            <td><strong>${esc(m.equipment_name || m.equipment_id)}</strong><div class="muted text-xs">${esc(m.serial_number || '')}</div></td>
                            <td>${esc(m.type)}</td>
                            <td class="tabular">${formatDate(m.created_at)}</td>
                            <td>${statusBadge(m.status)}</td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        </div>
    `;
}

function renderRecentRentals(rentals) {
    const recent = [...rentals].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 6);
    if (recent.length === 0) {
        return emptyState('rentals', 'No rentals yet', 'Create your first rental contract or import historical records.');
    }
    return `
        <div class="table-wrap">
            <table class="ms-table">
                <thead>
                    <tr>
                        <th>Rental ID</th>
                        <th>Customer</th>
                        <th class="text-right">Total</th>
                        <th>Status</th>
                    </tr>
                </thead>
                <tbody>
                    ${recent.map(r => `
                        <tr>
                            <td><strong class="mono">${esc(r.rental_id)}</strong></td>
                            <td>${esc(r.customer_name)}</td>
                            <td class="text-right tabular">${formatINR(r.grand_total, false)}</td>
                            <td>${statusBadge(r.status)}</td>
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        </div>
    `;
}

function renderAdminCharts(equipment, rentals, maintLogs) {
    if (!window.Chart) return;
    const isDark = getTheme() === 'dark';
    const textColor = isDark ? '#CBD5E1' : '#334155';
    const gridColor = isDark ? 'rgba(148, 163, 184, 0.14)' : 'rgba(15, 23, 42, 0.08)';

    // 1. Revenue vs Net Margin by Category (Grouped Bar)
    const revByCat = {};
    const costByCat = {};
    const eqCatById = new Map(equipment.map(e => [e.equipment_id, e.category]));

    for (const r of rentals) {
        const items = r.rental_items || [];
        const itemsSum = items.reduce((s, it) => s + (Number(it.subtotal) || 0), 0) || 1;
        for (const it of items) {
            const cat = it.category || eqCatById.get(it.equipment_id) || 'Other';
            // Allocate rental net revenue proportionally to item subtotal
            const share = items.length === 1 ? (Number(r.taxable_value) || Number(it.subtotal) || 0)
                : ((Number(it.subtotal) || 0) / itemsSum) * (Number(r.taxable_value) || itemsSum);
            revByCat[cat] = (revByCat[cat] || 0) + share;
        }
    }
    for (const m of maintLogs) {
        const cat = eqCatById.get(m.equipment_id) || m.category || 'Other';
        costByCat[cat] = (costByCat[cat] || 0) + (Number(m.cost) || 0);
    }

    const cats = [...new Set([...Object.keys(revByCat), ...Object.keys(costByCat)])];
    const revCanvas = document.getElementById('chartRevProfit');
    if (revCanvas) {
        if (cats.length === 0) {
            revCanvas.parentElement.innerHTML = emptyState('reports', 'No revenue data yet', 'Category revenue & profit bars populate automatically once rentals are created.');
        } else {
            const revVals = cats.map(c => round2(revByCat[c] || 0));
            const profitVals = cats.map(c => round2((revByCat[c] || 0) - (costByCat[c] || 0)));
            activeCharts.push(new window.Chart(revCanvas, {
                type: 'bar',
                data: {
                    labels: cats,
                    datasets: [
                        { label: 'Taxable Revenue (₹)', data: revVals, backgroundColor: '#0052CC', borderRadius: 6, maxBarThickness: 36 },
                        { label: 'Net Margin (₹)', data: profitVals, backgroundColor: '#00A896', borderRadius: 6, maxBarThickness: 36 }
                    ]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: {
                        legend: { labels: { color: textColor, boxWidth: 12 } },
                        tooltip: {
                            callbacks: { label: (ctx) => `${ctx.dataset.label}: ${formatINR(ctx.parsed.y)}` }
                        }
                    },
                    scales: {
                        x: { ticks: { color: textColor }, grid: { display: false } },
                        y: {
                            ticks: { color: textColor, callback: v => '₹' + Number(v).toLocaleString('en-IN') },
                            grid: { color: gridColor }
                        }
                    }
                }
            }));
        }
    }

    // 2. Fleet Utilization Breakdown (Doughnut)
    const donutCanvas = document.getElementById('chartUtilization');
    if (donutCanvas) {
        if (equipment.length === 0) {
            donutCanvas.parentElement.innerHTML = emptyState('box', 'No equipment yet', 'Add assets or import a register to track utilization.');
        } else {
            const counts = { Available: 0, Rented: 0, Maintenance: 0, Retired: 0 };
            equipment.forEach(e => {
                counts[e.status] = (counts[e.status] || 0) + 1;
            });
            const labels = Object.keys(counts).filter(k => counts[k] > 0);
            const colors = { Available: '#10B981', Rented: '#0052CC', Maintenance: '#F59E0B', Retired: '#64748B' };
            activeCharts.push(new window.Chart(donutCanvas, {
                type: 'doughnut',
                data: {
                    labels,
                    datasets: [{
                        data: labels.map(l => counts[l]),
                        backgroundColor: labels.map(l => colors[l] || '#94A3B8'),
                        borderWidth: 2,
                        borderColor: isDark ? '#131D31' : '#FFFFFF'
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    cutout: '64%',
                    plugins: {
                        legend: { position: 'bottom', labels: { color: textColor, padding: 14, boxWidth: 12 } }
                    }
                }
            }));
        }
    }

    // 3. Asset ROI / Payback Tracker
    const roiCanvas = document.getElementById('chartROI');
    if (roiCanvas) {
        const revByEq = {};
        for (const r of rentals) {
            for (const it of r.rental_items || []) {
                if (!it.is_addon && it.equipment_id) {
                    revByEq[it.equipment_id] = (revByEq[it.equipment_id] || 0) + (Number(it.subtotal) || 0);
                }
            }
        }
        const withCost = equipment
            .filter(e => Number(e.acquisition_cost) > 0)
            .map(e => {
                const earned = revByEq[e.equipment_id] || 0;
                const cost = Number(e.acquisition_cost);
                const pct = round2((earned / cost) * 100);
                return { label: `${e.equipment_name} (${e.serial_number})`, earned, cost, pct };
            })
            .sort((a, b) => b.pct - a.pct)
            .slice(0, 10);

        if (withCost.length === 0) {
            roiCanvas.parentElement.innerHTML = emptyState('rupee', 'No acquisition costs recorded yet', 'Add purchase cost on equipment items (Admin) to track ROI & payback progress.');
        } else {
            activeCharts.push(new window.Chart(roiCanvas, {
                type: 'bar',
                data: {
                    labels: withCost.map(x => x.label),
                    datasets: [{
                        label: 'Payback Achieved (%)',
                        data: withCost.map(x => Math.min(x.pct, 250)),
                        backgroundColor: withCost.map(x => x.pct >= 100 ? '#10B981' : x.pct >= 50 ? '#0052CC' : '#F59E0B'),
                        borderRadius: 6,
                        maxBarThickness: 26
                    }]
                },
                options: {
                    indexAxis: 'y',
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: {
                        legend: { display: false },
                        tooltip: {
                            callbacks: {
                                label: (ctx) => {
                                    const row = withCost[ctx.dataIndex];
                                    return `${row.pct}% payback (${formatINR(row.earned, false)} / ${formatINR(row.cost, false)})`;
                                }
                            }
                        }
                    },
                    scales: {
                        x: {
                            min: 0,
                            suggestedMax: 100,
                            ticks: { color: textColor, callback: v => `${v}%` },
                            grid: { color: gridColor }
                        },
                        y: { ticks: { color: textColor }, grid: { display: false } }
                    }
                }
            }));
        }
    }
}

export function cleanupDashboardCharts() {
    destroyCharts();
}

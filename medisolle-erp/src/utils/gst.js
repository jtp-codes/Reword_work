/**
 * Pure Indian GST Calculation Engine (CGST + SGST vs IGST, Inclusive vs Exclusive)
 *
 * Key compliance guarantees:
 * - Security Deposit is strictly excluded from taxable value and GST calculations.
 * - Intra-state supply (Shop state code === Customer state code) => CGST (rate/2) + SGST (rate/2).
 * - Inter-state supply (Shop state code !== Customer state code) => IGST (full rate).
 * - Inclusive mode cleanly extracts taxable base from entered gross: base = gross / (1 + rate/100).
 * - Exclusive mode adds GST on top of taxable value: gst = taxable * (rate/100).
 */

import { round2 } from './formatters.js';

/**
 * Determine supply type comparing shop state and customer state.
 * Accepts state codes ('27') or state names ('Maharashtra').
 */
export function detectSupplyType(shopState, customerState) {
    const a = String(shopState || '').trim().toLowerCase();
    const b = String(customerState || '').trim().toLowerCase();
    if (!a || !b) return 'intra'; // Default intra-state (local counter customer in Thakurli East, MH)
    return a === b ? 'intra' : 'inter';
}

/**
 * Compute full GST breakdown for a rental, sale, or quotation.
 *
 * @param {Object} params
 * @param {number} params.equipmentTotal   - Sum of equipment & add-on line subtotals
 * @param {number} [params.discount=0]     - Discount in INR (applied before GST on taxable line)
 * @param {number} [params.delivery=0]     - Delivery/installation charges in INR
 * @param {number} [params.deposit=0]      - Refundable security deposit (NEVER taxed)
 * @param {boolean} [params.gstEnabled=false]
 * @param {number} [params.gstRate=18]     - Percentage (0, 5, 12, 18, etc.)
 * @param {'exclusive'|'inclusive'} [params.gstMode='exclusive']
 * @param {'intra'|'inter'} [params.supplyType='intra']
 * @param {string} [params.hsnSac='9973']
 */
export function calculateGSTBreakdown({
    equipmentTotal = 0,
    discount = 0,
    delivery = 0,
    deposit = 0,
    gstEnabled = false,
    gstRate = 18,
    gstMode = 'exclusive',
    supplyType = 'intra',
    hsnSac = '9973'
} = {}) {
    const grossEquipment = Math.max(0, round2(equipmentTotal));
    const disc = Math.max(0, round2(discount));
    const deliv = Math.max(0, round2(delivery));
    const secDeposit = Math.max(0, round2(deposit));
    const rate = gstEnabled ? Math.max(0, Number(gstRate) || 0) : 0;
    const isIntra = supplyType !== 'inter';

    // Net pre-deposit amount entered by operator
    const netBeforeTaxOrGross = Math.max(0, round2(grossEquipment - disc + deliv));

    let taxableValue = netBeforeTaxOrGross;
    let totalGST = 0;
    let cgstRate = 0, sgstRate = 0, igstRate = 0;
    let cgstAmount = 0, sgstAmount = 0, igstAmount = 0;
    let grandTotal = netBeforeTaxOrGross;

    if (gstEnabled && rate > 0) {
        if (gstMode === 'inclusive') {
            // Back-calculate base taxable value cleanly so taxable + gst === entered gross
            taxableValue = round2(netBeforeTaxOrGross / (1 + rate / 100));
            totalGST = round2(netBeforeTaxOrGross - taxableValue);
            grandTotal = netBeforeTaxOrGross;
        } else {
            // Exclusive: add tax on top of taxable value
            taxableValue = netBeforeTaxOrGross;
            totalGST = round2(taxableValue * (rate / 100));
            grandTotal = round2(taxableValue + totalGST);
        }

        if (isIntra) {
            cgstRate = round2(rate / 2);
            sgstRate = round2(rate / 2);
            // Split symmetrically ensuring cgst + sgst === totalGST down to the last paisa
            cgstAmount = round2(totalGST / 2);
            sgstAmount = round2(totalGST - cgstAmount);
        } else {
            igstRate = round2(rate);
            igstAmount = totalGST;
        }
    }

    const totalPayableWithDeposit = round2(grandTotal + secDeposit);

    return {
        equipment_total: grossEquipment,
        discount: disc,
        delivery_charges: deliv,
        gst_enabled: Boolean(gstEnabled),
        gst_rate: rate,
        gst_mode: gstEnabled ? gstMode : 'none',
        supply_type: isIntra ? 'INTRA-STATE' : 'INTER-STATE',
        supply_label: isIntra
            ? (rate > 0 ? `CGST ${cgstRate}% + SGST ${sgstRate}%` : 'Intra-State (Exempt)')
            : (rate > 0 ? `IGST ${igstRate}%` : 'Inter-State (Exempt)'),
        hsn_sac: hsnSac || '9973',
        taxable_value: taxableValue,
        cgst_rate: cgstRate,
        cgst_amount: cgstAmount,
        sgst_rate: sgstRate,
        sgst_amount: sgstAmount,
        igst_rate: igstRate,
        igst_amount: igstAmount,
        total_gst: totalGST,
        grand_total: grandTotal,                  // Taxable + GST (revenue figure, excludes deposit!)
        security_deposit: secDeposit,             // Strictly isolated refundable liability
        total_with_deposit: totalPayableWithDeposit // Amount to collect at counter including deposit
    };
}

/**
 * Reconcile a rental return and compute deposit refund or additional balance due.
 */
export function calculateReturnSettlement({
    grandTotal = 0,
    amountPaid = 0,
    securityDeposit = 0,
    lateDays = 0,
    lateFeePerDay = 0,
    damageDeduction = 0,
    extraCharges = 0
} = {}) {
    const unpaidRentalBalance = Math.max(0, round2(Number(grandTotal) - Number(amountPaid)));
    const lateFee = Math.max(0, round2(Math.max(0, Number(lateDays)) * Math.max(0, Number(lateFeePerDay))));
    const damage = Math.max(0, round2(damageDeduction));
    const extra = Math.max(0, round2(extraCharges));
    const depositHeld = Math.max(0, round2(securityDeposit));

    const totalDeductions = round2(unpaidRentalBalance + lateFee + damage + extra);
    const netSettlement = round2(depositHeld - totalDeductions);

    return {
        unpaid_rental_balance: unpaidRentalBalance,
        late_days: Math.max(0, Math.round(Number(lateDays) || 0)),
        late_fee_per_day: Math.max(0, round2(lateFeePerDay)),
        late_fee: lateFee,
        damage_deduction: damage,
        extra_charges: extra,
        deposit_held: depositHeld,
        total_deductions: totalDeductions,
        refund_to_customer: netSettlement > 0 ? netSettlement : 0,
        additional_due_from_customer: netSettlement < 0 ? round2(Math.abs(netSettlement)) : 0,
        net_settlement: netSettlement
    };
}

/**
 * Calculate rental duration end date from startDate + period + duration.
 * Consistent inclusive convention:
 * - Daily (duration d): end = start + d days (e.g., 1 day from 10th => due 11th)
 * - Weekly (duration w): end = start + w*7 days
 * - Monthly (duration m): end = start + m calendar months
 * - Custom (duration d): end = start + d days
 */
export function calculateEndDateFromPeriod(startDateISO, period, duration) {
    if (!startDateISO) return '';
    const dur = Math.max(1, parseInt(duration, 10) || 1);
    const [y, m, d] = startDateISO.split('-').map(Number);
    if (!y || !m || !d) return '';
    const end = new Date(y, m - 1, d);
    if (period === 'Weekly') {
        end.setDate(end.getDate() + dur * 7);
    } else if (period === 'Monthly') {
        const origDay = end.getDate();
        end.setMonth(end.getMonth() + dur);
        // Handle month-end rollover (e.g. Jan 31 + 1 month -> Feb 28)
        if (end.getDate() !== origDay) end.setDate(0);
    } else {
        end.setDate(end.getDate() + dur);
    }
    return `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, '0')}-${String(end.getDate()).padStart(2, '0')}`;
}

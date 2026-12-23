/**
 * SheetJS (.xlsx / .csv) Paper-Register Bulk Importer
 * Expected columns: Customer_Name, Phone, Item_Name, Serial_No, Start_Date, Due_Date, Deposit_Paid, Rate
 * Optional columns: Category, Address, City, State, Period, Status, Acquisition_Cost, Notes
 *
 * Performs strict row-by-row validation (mandatory 10-digit Indian mobile numbers, unique serials,
 * valid dates) and previews valid vs invalid rows before committing to IndexedDB.
 */

import { DEFAULT_CATEGORIES } from '../utils/config.js';
import { sha256 } from '../utils/crypto.js';
import {
    daysBetween,
    generateCustomerId,
    generateEquipmentId,
    generateRentalId,
    isValidIndianMobile,
    normalizeIndianPhone,
    parseAnyDate,
    round2,
    toISODate
} from '../utils/formatters.js';
import { triggerDownload } from '../utils/ui.js';
import {
    addRecord,
    encryptCustomerRecord,
    getAll,
    logAudit,
    notifyCriticalWrite,
    putRecord
} from './indexeddb.js';

/** Normalize header key flexibly (e.g. "Customer Name" / "customer_name" -> "customer_name") */
function normalizeHeader(h) {
    return String(h || '')
        .trim()
        .toLowerCase()
        .replace(/[\s\-]+/g, '_')
        .replace(/[^a-z0-9_]/g, '');
}

const COLUMN_ALIASES = {
    customer_name: ['customer_name', 'customer', 'name', 'client_name', 'patient_name'],
    phone: ['phone', 'mobile', 'phone_number', 'mobile_no', 'contact', 'contact_no'],
    item_name: ['item_name', 'equipment', 'equipment_name', 'item', 'machine'],
    serial_no: ['serial_no', 'serial', 'serial_number', 'sn', 'unit_serial'],
    start_date: ['start_date', 'from_date', 'rental_start', 'issue_date', 'date'],
    due_date: ['due_date', 'end_date', 'return_date', 'to_date'],
    deposit_paid: ['deposit_paid', 'deposit', 'security_deposit', 'advance'],
    rate: ['rate', 'rental_rate', 'rent', 'monthly_rate', 'daily_rate', 'amount'],
    category: ['category', 'type', 'equipment_category'],
    address: ['address', 'delivery_address'],
    city: ['city', 'location'],
    state: ['state'],
    period: ['period', 'rental_period', 'billing_cycle'],
    status: ['status', 'rental_status'],
    acquisition_cost: ['acquisition_cost', 'purchase_cost', 'cost'],
    notes: ['notes', 'remarks']
};

function mapRow(rawObj) {
    const normalized = {};
    for (const [k, v] of Object.entries(rawObj)) {
        normalized[normalizeHeader(k)] = v;
    }
    const out = {};
    for (const [target, aliases] of Object.entries(COLUMN_ALIASES)) {
        for (const alias of aliases) {
            if (normalized[alias] !== undefined && normalized[alias] !== '') {
                out[target] = normalized[alias];
                break;
            }
        }
    }
    return out;
}

/** Generate & download a clean blank Excel paper-register template */
export function downloadImportTemplate() {
    if (!window.XLSX) throw new Error('SheetJS (xlsx) library not loaded.');
    const headers = [[
        'Customer_Name', 'Phone', 'Item_Name', 'Serial_No',
        'Start_Date', 'Due_Date', 'Deposit_Paid', 'Rate',
        'Category', 'Address', 'City', 'Period', 'Status', 'Acquisition_Cost', 'Notes'
    ]];
    const instructions = [[
        'e.g. Rajesh Nair', '9820123456', 'Oxygen Concentrator 5L', 'OC-SN-001',
        '01/12/2026', '31/12/2026', 5000, 3500,
        'Oxygen Concentrator', 'Flat 12, Dombivli East', 'Thane', 'Monthly', 'Active', 28000, 'Delete this example row before uploading'
    ]];
    const wb = window.XLSX.utils.book_new();
    const ws = window.XLSX.utils.aoa_to_sheet([...headers, ...instructions]);
    ws['!cols'] = [
        { wch: 22 }, { wch: 14 }, { wch: 26 }, { wch: 16 },
        { wch: 13 }, { wch: 13 }, { wch: 14 }, { wch: 12 },
        { wch: 22 }, { wch: 28 }, { wch: 14 }, { wch: 11 }, { wch: 11 }, { wch: 16 }, { wch: 30 }
    ];
    window.XLSX.utils.book_append_sheet(wb, ws, 'Paper_Register');
    const out = window.XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    triggerDownload(
        new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
        'Medisolle_Paper_Register_Template.xlsx'
    );
}

/** Parse uploaded .xlsx/.xls/.csv and return strictly validated preview rows */
export async function parseAndValidateRegister(file) {
    if (!window.XLSX) throw new Error('SheetJS (xlsx) library not loaded.');
    const buf = await file.arrayBuffer();
    const wb = window.XLSX.read(buf, { type: 'array', cellDates: false });
    const firstSheetName = wb.SheetNames[0];
    if (!firstSheetName) throw new Error('Workbook contains no sheets.');

    const sheet = wb.Sheets[firstSheetName];
    const rawRows = window.XLSX.utils.sheet_to_json(sheet, { defval: '', raw: true });
    if (rawRows.length === 0) {
        return { sheetName: firstSheetName, total: 0, validRows: [], invalidRows: [], rows: [] };
    }

    const existingEquipment = await getAll('equipment');
    const existingSerials = new Set(existingEquipment.map(e => String(e.serial_number || '').trim().toLowerCase()));
    const seenSerialsInFile = new Set();

    const rows = rawRows.map((raw, idx) => {
        const rowNum = idx + 2; // Excel row number (header = row 1)
        const r = mapRow(raw);
        const errors = [];

        const customerName = String(r.customer_name || '').trim();
        const phone = normalizeIndianPhone(r.phone);
        const itemName = String(r.item_name || '').trim();
        const serialNo = String(r.serial_no || '').trim();
        const startDate = parseAnyDate(r.start_date);
        const dueDate = parseAnyDate(r.due_date);
        const depositPaid = r.deposit_paid === '' || r.deposit_paid === undefined ? 0 : Number(String(r.deposit_paid).replace(/[₹,\s]/g, ''));
        const rate = r.rate === '' || r.rate === undefined ? 0 : Number(String(r.rate).replace(/[₹,\s]/g, ''));
        const acqCost = r.acquisition_cost === '' || r.acquisition_cost === undefined ? 0 : Number(String(r.acquisition_cost).replace(/[₹,\s]/g, ''));
        const category = String(r.category || '').trim() || guessCategory(itemName);
        const periodRaw = String(r.period || '').trim().toLowerCase();
        const period = periodRaw.startsWith('day') ? 'Daily'
            : periodRaw.startsWith('week') ? 'Weekly'
            : periodRaw.startsWith('month') ? 'Monthly'
            : 'Custom';
        const statusRaw = String(r.status || '').trim().toLowerCase();
        const status = statusRaw === 'returned' ? 'Returned' : 'Active';

        if (!customerName) errors.push('Missing Customer_Name');
        if (!isValidIndianMobile(phone)) {
            errors.push(`Invalid 10-digit Indian mobile "${r.phone || ''}" (must start with 6–9)`);
        }
        if (!itemName) errors.push('Missing Item_Name');
        if (!serialNo) {
            errors.push('Missing Serial_No');
        } else {
            const key = serialNo.toLowerCase();
            if (existingSerials.has(key)) errors.push(`Serial "${serialNo}" already exists in inventory`);
            else if (seenSerialsInFile.has(key)) errors.push(`Duplicate Serial "${serialNo}" inside file`);
            seenSerialsInFile.add(key);
        }
        if (!startDate) errors.push(`Invalid Start_Date "${r.start_date || ''}"`);
        if (!dueDate) errors.push(`Invalid Due_Date "${r.due_date || ''}"`);
        if (startDate && dueDate && dueDate < startDate) errors.push('Due_Date is before Start_Date');
        if (!Number.isFinite(depositPaid) || depositPaid < 0) errors.push('Deposit_Paid must be ≥ 0');
        if (!Number.isFinite(rate) || rate < 0) errors.push('Rate must be ≥ 0');

        return {
            rowNum,
            valid: errors.length === 0,
            errors,
            data: {
                customer_name: customerName,
                phone,
                address: String(r.address || '').trim(),
                city: String(r.city || '').trim(),
                state: String(r.state || 'Maharashtra').trim(),
                item_name: itemName,
                serial_no: serialNo,
                category,
                start_date: startDate ? toISODate(startDate) : '',
                due_date: dueDate ? toISODate(dueDate) : '',
                deposit_paid: Number.isFinite(depositPaid) ? round2(depositPaid) : 0,
                rate: Number.isFinite(rate) ? round2(rate) : 0,
                period,
                status,
                acquisition_cost: Number.isFinite(acqCost) && acqCost > 0 ? round2(acqCost) : 0,
                notes: String(r.notes || '').trim()
            }
        };
    });

    return {
        sheetName: firstSheetName,
        total: rows.length,
        rows,
        validRows: rows.filter(x => x.valid),
        invalidRows: rows.filter(x => !x.valid)
    };
}

function guessCategory(itemName) {
    const low = String(itemName || '').toLowerCase();
    for (const c of DEFAULT_CATEGORIES) {
        const firstWord = c.category_name.toLowerCase().split(/[\s/]+/)[0];
        if (firstWord && low.includes(firstWord)) return c.category_name;
    }
    if (low.includes('bipap') || low.includes('cpap')) return 'BiPAP / CPAP Machine';
    if (low.includes('oxygen') || low.includes('o2')) return 'Oxygen Concentrator';
    if (low.includes('suction') || low.includes('vac')) return 'Suction / VAC Machine';
    if (low.includes('bed')) return low.includes('motor') ? 'Motorised ICU Bed' : 'Manual ICU Bed';
    if (low.includes('monitor')) return 'Cardiac Monitor';
    if (low.includes('wheel')) return 'Wheelchair';
    if (low.includes('vent')) return 'Ventilator';
    return 'Imported Equipment';
}

/** Commit validated rows into IndexedDB (deduplicates customers by phone_hash) */
export async function commitRegisterImport(validRows, user = null) {
    const [existingCats, existingEq, existingCust, existingRnt] = await Promise.all([
        getAll('categories'),
        getAll('equipment'),
        getAll('customers'),
        getAll('rentals')
    ]);

    const catMap = new Map(existingCats.map(c => [c.category_name.toLowerCase(), c]));
    const eqIds = new Set(existingEq.map(e => e.equipment_id));
    const custIds = new Set(existingCust.map(c => c.customer_id));
    const custByPhoneHash = new Map(existingCust.filter(c => c.phone_hash).map(c => [c.phone_hash, c]));
    const rntIds = new Set(existingRnt.map(r => r.rental_id));

    let importedCustomers = 0;
    let importedCategories = 0;
    let importedEquipment = 0;
    let importedRentals = 0;

    for (const row of validRows) {
        const d = row.data;
        const nowIso = new Date().toISOString();

        // 1. Category (create if missing)
        if (!catMap.has(d.category.toLowerCase())) {
            const preset = DEFAULT_CATEGORIES.find(c => c.category_name.toLowerCase() === d.category.toLowerCase());
            const newCat = {
                category_name: d.category,
                hsn_sac: preset?.hsn_sac || '9973',
                default_gst_rate: preset?.default_gst_rate ?? 12,
                type: preset?.type || 'Rental Equipment',
                created_at: nowIso
            };
            newCat.id = await addRecord('categories', newCat);
            catMap.set(d.category.toLowerCase(), newCat);
            importedCategories++;
        }
        const catObj = catMap.get(d.category.toLowerCase());

        // 2. Customer (deduplicate by SHA-256 phone hash)
        const pHash = sha256(d.phone);
        let custRecord = custByPhoneHash.get(pHash);
        if (!custRecord) {
            const plainCust = {
                customer_id: generateCustomerId(custIds),
                customer_name: d.customer_name,
                contact_person: '',
                customer_type: 'Individual / Home Care',
                phone: d.phone,
                alt_phone: '',
                email: '',
                address: d.address,
                city: d.city,
                state: d.state || 'Maharashtra',
                state_code: '27',
                pincode: '',
                gstin: '',
                doctor_name: '',
                notes: 'Imported from paper register',
                kyc_attachments: [],
                status: 'Active',
                created_at: nowIso,
                updated_at: nowIso
            };
            const encCust = encryptCustomerRecord(plainCust);
            encCust.id = await addRecord('customers', encCust);
            custRecord = encCust;
            custByPhoneHash.set(pHash, custRecord);
            importedCustomers++;
        }

        // 3. Equipment
        const isReturned = d.status === 'Returned';
        const eqRecord = {
            equipment_id: generateEquipmentId(eqIds),
            equipment_name: d.item_name,
            category: catObj.category_name,
            serial_number: d.serial_no,
            manufacturer: '',
            hsn_sac: catObj.hsn_sac || '9018',
            daily_rate: d.period === 'Daily' ? d.rate : 0,
            weekly_rate: d.period === 'Weekly' ? d.rate : 0,
            monthly_rate: d.period === 'Monthly' ? d.rate : 0,
            purchase_date: '',
            acquisition_cost: d.acquisition_cost || 0,
            calibration_due: '',
            condition_notes: d.notes || 'Imported from paper register',
            status: isReturned ? 'Available' : 'Rented',
            created_at: nowIso,
            updated_at: nowIso
        };
        eqRecord.id = await addRecord('equipment', eqRecord);
        importedEquipment++;

        // 4. Rental
        const spanDays = Math.max(1, daysBetween(d.start_date, d.due_date));
        const rnt = {
            rental_id: generateRentalId(rntIds),
            invoice_no: '',
            customer_id: custRecord.customer_id,
            customer_name: custRecord.customer_name,
            customer_state: custRecord.state || 'Maharashtra',
            customer_gstin: custRecord.gstin || '',
            rental_period: d.period,
            duration: d.period === 'Monthly' ? Math.max(1, Math.round(spanDays / 30))
                : d.period === 'Weekly' ? Math.max(1, Math.round(spanDays / 7))
                : spanDays,
            start_date: d.start_date,
            end_date: d.due_date,
            actual_return_date: isReturned ? d.due_date : null,
            status: isReturned ? 'Returned' : 'Active',
            rental_items: [{
                equipment_db_id: eqRecord.id,
                equipment_id: eqRecord.equipment_id,
                equipment_name: eqRecord.equipment_name,
                serial_number: eqRecord.serial_number,
                category: eqRecord.category,
                hsn_sac: eqRecord.hsn_sac || '9973',
                rental_rate: d.rate,
                duration: 1,
                subtotal: d.rate,
                is_addon: false
            }],
            equipment_total: d.rate,
            discount: 0,
            delivery_charges: 0,
            taxable_value: d.rate,
            gst_applicable: false,
            gst_rate: 0,
            gst_mode: 'none',
            supply_type: 'INTRA-STATE',
            cgst_rate: 0, cgst_amount: 0,
            sgst_rate: 0, sgst_amount: 0,
            igst_rate: 0, igst_amount: 0,
            gst_amount: 0,
            grand_total: d.rate,
            security_deposit: d.deposit_paid,
            amount_paid: d.rate,
            payment_status: d.rate > 0 ? 'Paid' : 'Pending',
            payment_mode: 'Cash',
            notes: [d.notes, 'Imported from paper register'].filter(Boolean).join(' — '),
            created_by: user?.username || 'import',
            imported: true,
            created_at: nowIso,
            updated_at: nowIso
        };
        await addRecord('rentals', rnt);
        importedRentals++;

        // Ensure existing customer stays intact if already present
        if (!custRecord.updated_at) {
            custRecord.updated_at = nowIso;
            await putRecord('customers', custRecord);
        }
    }

    await logAudit({
        user,
        action: 'Paper Register Import',
        entityType: 'import',
        details: `Imported ${importedRentals} rentals, ${importedEquipment} equipment, ${importedCustomers} new customers, ${importedCategories} new categories`
    });
    notifyCriticalWrite('excel_import');

    return { importedCategories, importedCustomers, importedEquipment, importedRentals };
}

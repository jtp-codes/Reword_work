/**
 * Formatters, Validators & Collision-Safe DateTime ID Generators
 */

const inrFormatter = new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
});

const inrWholeFormatter = new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0
});

const indianNumFormatter = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
});

/** Format number as Indian Rupee with decimals (₹1,25,000.00) */
export function formatINR(amount, decimals = true) {
    const val = Number(amount);
    if (!Number.isFinite(val)) return decimals ? '₹0.00' : '₹0';
    return decimals ? inrFormatter.format(val) : inrWholeFormatter.format(Math.round(val));
}

/** Format currency safely for jsPDF built-in Helvetica (no Unicode ₹ glyph glitches) */
export function formatINRPlain(amount) {
    const val = Number(amount);
    if (!Number.isFinite(val)) return 'Rs. 0.00';
    return `Rs. ${indianNumFormatter.format(val)}`;
}

/** Format plain Indian number with grouping */
export function formatIndianNumber(amount) {
    const val = Number(amount);
    if (!Number.isFinite(val)) return '0';
    return new Intl.NumberFormat('en-IN').format(val);
}

/** Generate ddMMYYhhmm stamp from a Date (local time) */
export function getDateTimeStamp(date = new Date()) {
    const dd = String(date.getDate()).padStart(2, '0');
    const MM = String(date.getMonth() + 1).padStart(2, '0');
    const YY = String(date.getFullYear()).slice(-2);
    const hh = String(date.getHours()).padStart(2, '0');
    const mm = String(date.getMinutes()).padStart(2, '0');
    return `${dd}${MM}${YY}${hh}${mm}`;
}

/** Ensure generated DateTime ID does not collide with an existing Set of IDs */
function makeUniqueId(base, existingIds) {
    if (!existingIds || !existingIds.has(base)) {
        if (existingIds) existingIds.add(base);
        return base;
    }
    let counter = 2;
    while (existingIds.has(`${base}-${String(counter).padStart(2, '0')}`)) {
        counter++;
    }
    const candidate = `${base}-${String(counter).padStart(2, '0')}`;
    existingIds.add(candidate);
    return candidate;
}

export function generateEquipmentId(existingIds, date = new Date()) {
    return makeUniqueId(`EQ-${getDateTimeStamp(date)}`, existingIds);
}

export function generateCustomerId(existingIds, date = new Date()) {
    return makeUniqueId(`CUST-${getDateTimeStamp(date)}`, existingIds);
}

export function generateRentalId(existingIds, date = new Date()) {
    return makeUniqueId(`RNT-${date.getFullYear()}-${getDateTimeStamp(date)}`, existingIds);
}

export function generateMaintenanceLogId(existingIds, date = new Date()) {
    return makeUniqueId(`LOG-${getDateTimeStamp(date)}`, existingIds);
}

export function generateUserId(existingIds, date = new Date()) {
    return makeUniqueId(`USR-${getDateTimeStamp(date)}`, existingIds);
}

/** Today as local YYYY-MM-DD (safe against UTC timezone shift!) */
export function todayISO() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

/** Format YYYY-MM-DD or ISO timestamp to DD/MM/YYYY */
export function formatDate(value) {
    if (!value) return '—';
    const d = parseAnyDate(value);
    if (!d) return String(value);
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    return `${dd}/${mm}/${yyyy}`;
}

/** Format ISO timestamp to DD/MM/YYYY HH:mm */
export function formatDateTime(value) {
    if (!value) return '—';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    return `${formatDate(d)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * Parse diverse date inputs reliably: YYYY-MM-DD, DD/MM/YYYY, DD-MM-YYYY, Date, Excel serial.
 * Returns local midnight Date object or null.
 */
export function parseAnyDate(input) {
    if (!input && input !== 0) return null;
    if (input instanceof Date) {
        if (Number.isNaN(input.getTime())) return null;
        return new Date(input.getFullYear(), input.getMonth(), input.getDate());
    }
    if (typeof input === 'number' && Number.isFinite(input) && input > 20000 && input < 80000) {
        // Excel serial date (1900 epoch with Lotus 1-2-3 leap-year offset)
        const utcMs = Math.round((input - 25569) * 86400 * 1000);
        const d = new Date(utcMs);
        return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    }
    const str = String(input).trim();
    if (!str) return null;

    // YYYY-MM-DD (or ISO string starting with YYYY-MM-DD)
    let m = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (m) {
        const y = parseInt(m[1], 10);
        const mo = parseInt(m[2], 10);
        const day = parseInt(m[3], 10);
        const d = new Date(y, mo - 1, day);
        if (d.getFullYear() === y && d.getMonth() === mo - 1 && d.getDate() === day) return d;
        return null;
    }

    // DD/MM/YYYY or DD-MM-YYYY (or 2-digit year DD/MM/YY)
    m = str.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
    if (m) {
        const day = parseInt(m[1], 10);
        const mo = parseInt(m[2], 10);
        let y = parseInt(m[3], 10);
        if (y < 100) y += y >= 70 ? 1900 : 2000;
        const d = new Date(y, mo - 1, day);
        if (d.getFullYear() === y && d.getMonth() === mo - 1 && d.getDate() === day) return d;
        return null;
    }

    const fallback = new Date(str);
    if (!Number.isNaN(fallback.getTime())) {
        return new Date(fallback.getFullYear(), fallback.getMonth(), fallback.getDate());
    }
    return null;
}

/** Convert Date to local YYYY-MM-DD */
export function toISODate(date) {
    const d = parseAnyDate(date);
    if (!d) return '';
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Whole-day difference from today (target - today). Negative = overdue. */
export function daysUntil(dateValue) {
    const target = parseAnyDate(dateValue);
    if (!target) return null;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.round((target - today) / 86400000);
}

/** Whole-day difference between two dates (end - start). */
export function daysBetween(startValue, endValue) {
    const s = parseAnyDate(startValue);
    const e = parseAnyDate(endValue);
    if (!s || !e) return 0;
    return Math.round((e - s) / 86400000);
}

/** Normalize Indian phone input by stripping spaces, dashes, +91, leading 0 */
export function normalizeIndianPhone(raw) {
    let digits = String(raw || '').replace(/\D/g, '');
    if (digits.length === 12 && digits.startsWith('91')) {
        digits = digits.slice(2);
    } else if (digits.length === 11 && digits.startsWith('0')) {
        digits = digits.slice(1);
    }
    return digits;
}

/** Validate mandatory 10-digit Indian mobile number (starts with 6-9) */
export function isValidIndianMobile(raw) {
    const d = normalizeIndianPhone(raw);
    return /^[6-9]\d{9}$/.test(d);
}

/** Validate 10-digit Indian phone loosely (if legacy landline entered manually) */
export function isValidTenDigitPhone(raw) {
    return /^\d{10}$/.test(normalizeIndianPhone(raw));
}

/** Validate optional Indian GSTIN (15 chars) */
export function isValidGSTIN(gstin) {
    if (!gstin || String(gstin).trim() === '') return true;
    return /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/i.test(String(gstin).trim());
}

/** Build zero-cost WhatsApp wa.me deep link */
export function buildWhatsAppURL(phone10, message) {
    const clean = normalizeIndianPhone(phone10);
    if (!clean) return '#';
    const text = encodeURIComponent(message || '');
    return `https://wa.me/91${clean}${text ? `?text=${text}` : ''}`;
}

/** Build zero-cost Google Maps directions deep link */
export function buildMapsURL(address) {
    if (!address) return '#';
    return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(String(address).trim())}`;
}

/** Convert integer/decimal INR amount into Indian numbering words (Crore/Lakh/Thousand) */
export function amountToIndianWords(amount) {
    const n = Math.round(Number(amount) || 0);
    if (n === 0) return 'Rupees Zero Only';
    if (n < 0) return `Minus ${amountToIndianWords(Math.abs(n))}`;

    const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
        'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
    const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

    function twoDigits(num) {
        if (num < 20) return ones[num];
        return tens[Math.floor(num / 10)] + (num % 10 ? ' ' + ones[num % 10] : '');
    }

    function threeDigits(num) {
        let str = '';
        if (num >= 100) {
            str += ones[Math.floor(num / 100)] + ' Hundred';
            num %= 100;
            if (num) str += ' ';
        }
        if (num) str += twoDigits(num);
        return str;
    }

    let rem = n;
    const parts = [];
    const crore = Math.floor(rem / 10000000); rem %= 10000000;
    const lakh = Math.floor(rem / 100000); rem %= 100000;
    const thousand = Math.floor(rem / 1000); rem %= 1000;
    if (crore) parts.push(`${threeDigits(crore)} Crore`);
    if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
    if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
    if (rem) parts.push(threeDigits(rem));
    return `Rupees ${parts.join(' ')} Only`;
}

/** Escape HTML to prevent XSS in template rendering */
export function esc(value) {
    if (value === null || value === undefined) return '';
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** Compute avatar initials (max 2 chars) */
export function initials(name) {
    const clean = String(name || 'U').trim();
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return clean.slice(0, 2).toUpperCase();
}

/** Timestamp suitable for backup filenames */
export function fileTimestamp(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    const hh = String(date.getHours()).padStart(2, '0');
    const mm = String(date.getMinutes()).padStart(2, '0');
    const ss = String(date.getSeconds()).padStart(2, '0');
    return `${y}-${m}-${d}_${hh}${mm}${ss}`;
}

/** Round to 2 decimal places accurately */
export function round2(val) {
    const n = Number(val) || 0;
    return Math.round((n + Number.EPSILON) * 100) / 100;
}

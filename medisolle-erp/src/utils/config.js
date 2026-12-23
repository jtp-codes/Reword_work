/**
 * Medisolle ERP & Rental Management PWA — Global Configuration & Constants
 * All business defaults come directly from Medisolle's shop details.
 * Zero fake customers, fake rentals, or fake equipment are ever seeded.
 */

export const APP_META = {
    name: 'Medisolle ERP',
    legalName: 'Medisolle',
    subtitle: 'Surgical & Pharmaceutical Distributors',
    tagline: 'Keeping Hopes Alive',
    version: '1.0.0',
    schemaVersion: 1,
    dbName: 'MedisolleERP_DB',
    dbVersion: 1,
    backupFormat: 'MedisolleERP_Backup',
    backupVersion: '1.0'
};

export const DEFAULT_SHOP_SETTINGS = {
    business_name: 'Medisolle',
    subtitle: 'Surgical & Pharmaceutical Distributors',
    tagline: 'Keeping Hopes Alive',
    owners: 'Anil Joseph & Chacko Varghese',
    address_line1: 'Shop No. 7, F Wing, Shree Mangal Murti Complex',
    address_line2: 'Behind Karnataka Bank, Thakurli East',
    city: 'Thakurli East',
    pincode: '421201',
    state: 'Maharashtra',
    state_code: '27',
    phone_primary: '+91 9820141131',
    phone_secondary: '+91 9820101131',
    whatsapp_number: '919820141131',
    email: '',
    gstin: '',
    upi_id: '',
    upi_payee_name: 'Medisolle',
    bank_name: '',
    bank_account: '',
    bank_ifsc: '',
    bank_branch: '',
    invoice_prefix: 'INV',
    quotation_prefix: 'QT',
    challan_prefix: 'DC',
    default_gst_rate: 18,
    default_sac_rental: '9973',
    default_hsn_equipment: '9018',
    auto_backup_on_write: true,
    include_kyc_in_backup: true,
    late_fee_multiplier: 1.0,
    invoice_terms: [
        '1. All rented medical equipment remains the sole property of Medisolle.',
        '2. Equipment must be used strictly for medical/healthcare purposes as advised by a qualified doctor.',
        '3. Security deposit is refundable strictly upon return of equipment in good working condition with all accessories.',
        '4. Customer is responsible for physical damage, liquid ingress, missing accessories, or unauthorized repair during the rental period.',
        '5. Late returns beyond the agreed due date will be charged pro-rata at the applicable daily rental rate.',
        '6. GST (CGST+SGST or IGST) is charged extra as applicable under Indian GST law. Security deposits are non-taxable refundable liabilities.',
        '7. Subject to Kalyan/Thane (Maharashtra) jurisdiction. This is a computer-generated document.'
    ].join('\n'),
    whatsapp_reminder_template:
        'Hello {{customer_name}}, this is a gentle reminder from *Medisolle* ({{shop_phone}}) regarding your medical equipment rental *{{rental_id}}* ({{items}}). {{status_line}} Please let us know if you would like to extend or schedule pickup at your convenience. Address: Thakurli East, 421201. — *Keeping Hopes Alive*'
};

/**
 * Standard Medisolle reference categories (taxonomy only — zero fake inventory).
 * Seeded optionally during first-time Admin setup and fully editable/deletable.
 */
export const DEFAULT_CATEGORIES = [
    { category_name: 'Oxygen Concentrator', hsn_sac: '9019', default_gst_rate: 12, type: 'Rental Equipment' },
    { category_name: 'BiPAP / CPAP Machine', hsn_sac: '9019', default_gst_rate: 12, type: 'Rental Equipment' },
    { category_name: 'Ventilator', hsn_sac: '9018', default_gst_rate: 12, type: 'Rental Equipment' },
    { category_name: 'Suction / VAC Machine', hsn_sac: '9018', default_gst_rate: 12, type: 'Rental Equipment' },
    { category_name: 'Motorised ICU Bed', hsn_sac: '9402', default_gst_rate: 18, type: 'Rental Equipment' },
    { category_name: 'Manual ICU Bed', hsn_sac: '9402', default_gst_rate: 18, type: 'Rental Equipment' },
    { category_name: 'Cardiac Monitor', hsn_sac: '9018', default_gst_rate: 12, type: 'Rental Equipment' },
    { category_name: 'Wheelchair', hsn_sac: '8713', default_gst_rate: 5, type: 'Rental Equipment' },
    { category_name: 'Infusion Pump', hsn_sac: '9018', default_gst_rate: 12, type: 'Rental Equipment' },
    { category_name: 'Defibrillator', hsn_sac: '9018', default_gst_rate: 12, type: 'Rental Equipment' },
    { category_name: 'Disposables & Surgical Supplies', hsn_sac: '9018', default_gst_rate: 12, type: 'Sale / Consumable' },
    { category_name: 'Sleep Study Service', hsn_sac: '9993', default_gst_rate: 18, type: 'Service' },
    { category_name: 'Personal Nursing Service', hsn_sac: '9993', default_gst_rate: 0, type: 'Service' }
];

/**
 * Mandatory post-return BME sanitization checklist items.
 * Equipment in Maintenance/Sanitization cannot return to Available until all items are signed off.
 */
export const SANITIZATION_CHECKLIST_ITEMS = [
    { key: 'filter_clean', label: 'Air / intake filter cleaned or replaced with sterile unit' },
    { key: 'tubing_disinfected', label: 'Tubing, masks & breathing circuit disinfected / replaced' },
    { key: 'casing_wiped', label: 'Outer casing, handles & control panel wiped with medical-grade disinfectant' },
    { key: 'accessories_verified', label: 'Power cord, batteries, humidifier & accessories verified intact' },
    { key: 'functional_test', label: 'Functional / flow / pressure / alarm test passed & safe for patient use' }
];

export const INDIAN_STATES = [
    { code: '27', name: 'Maharashtra' },
    { code: '01', name: 'Jammu & Kashmir' },
    { code: '02', name: 'Himachal Pradesh' },
    { code: '03', name: 'Punjab' },
    { code: '04', name: 'Chandigarh' },
    { code: '05', name: 'Uttarakhand' },
    { code: '06', name: 'Haryana' },
    { code: '07', name: 'Delhi' },
    { code: '08', name: 'Rajasthan' },
    { code: '09', name: 'Uttar Pradesh' },
    { code: '10', name: 'Bihar' },
    { code: '11', name: 'Sikkim' },
    { code: '12', name: 'Arunachal Pradesh' },
    { code: '13', name: 'Nagaland' },
    { code: '14', name: 'Manipur' },
    { code: '15', name: 'Mizoram' },
    { code: '16', name: 'Tripura' },
    { code: '17', name: 'Meghalaya' },
    { code: '18', name: 'Assam' },
    { code: '19', name: 'West Bengal' },
    { code: '20', name: 'Jharkhand' },
    { code: '21', name: 'Odisha' },
    { code: '22', name: 'Chhattisgarh' },
    { code: '23', name: 'Madhya Pradesh' },
    { code: '24', name: 'Gujarat' },
    { code: '26', name: 'Dadra & Nagar Haveli and Daman & Diu' },
    { code: '28', name: 'Andhra Pradesh (Old)' },
    { code: '29', name: 'Karnataka' },
    { code: '30', name: 'Goa' },
    { code: '31', name: 'Lakshadweep' },
    { code: '32', name: 'Kerala' },
    { code: '33', name: 'Tamil Nadu' },
    { code: '34', name: 'Puducherry' },
    { code: '35', name: 'Andaman & Nicobar Islands' },
    { code: '36', name: 'Telangana' },
    { code: '37', name: 'Andhra Pradesh' },
    { code: '38', name: 'Ladakh' }
];

export const HSN_SAC_OPTIONS = [
    { code: '9973', label: '9973 — Leasing / Rental of Medical Equipment' },
    { code: '9018', label: '9018 — Medical, Surgical Instruments & Apparatus' },
    { code: '9019', label: '9019 — Oxygen Therapy, BiPAP, CPAP & Respiratory' },
    { code: '9402', label: '9402 — Hospital / ICU Beds & Medical Furniture' },
    { code: '8713', label: '8713 — Wheelchairs & Invalid Carriages' },
    { code: '9021', label: '9021 — Orthopaedic & Rehabilitation Appliances' },
    { code: '9993', label: '9993 — Human Health / Nursing / Sleep Study Services' }
];

export const EQUIPMENT_STATUSES = ['Available', 'Rented', 'Maintenance', 'Retired'];

export const CUSTOMER_TYPES = ['Individual / Home Care', 'Hospital', 'Clinic', 'Nursing Home', 'Corporate'];

export const PAYMENT_MODES = ['UPI', 'Cash', 'Bank Transfer (NEFT/IMPS)', 'Card', 'Cheque'];

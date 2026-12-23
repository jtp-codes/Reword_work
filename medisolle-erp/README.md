# Medisolle ERP & Rental Management PWA

**Keeping Hopes Alive** — 100% Local-First, Offline-Ready Medical Equipment Rental & ERP Progressive Web App built for **Medisolle** (Surgical & Pharmaceutical Distributors, Shop No. 7, F Wing, Shree Mangal Murti Complex, Behind Karnataka Bank, Thakurli East, 421201 | Helpline: +91 9820141131 / +91 9820101131 | Proprietors: Anil Joseph & Chacko Varghese).

---

## Core Guarantees

- **100% Local-First / Zero Cloud Storage:** Customer details, KYC photos/prescriptions, rentals, audit logs, and settings live strictly inside the browser's encrypted `IndexedDB` (`MedisolleERP_DB`). Nothing is ever transmitted to any server.
- **Zero External CDN Dependencies:** All vendor libraries (`CryptoJS`, `Chart.js`, `SheetJS`, `jsPDF`, `jsPDF-AutoTable`, `qrcode-generator`, `html5-qrcode`) and crisp inline SVG icons are self-hosted inside `assets/vendor/` — works offline out of the box and installs cleanly as a Desktop/Mobile PWA.
- **Zero Running Cost:** Uses native `https://wa.me/91...` WhatsApp deep links and `https://www.google.com/maps/dir/?api=1&destination=...` Google Maps deep links instead of paid APIs.
- **Real Data Only:** Boots cleanly with a **First-Time Administrator Setup Wizard** (no hardcoded demo password, no fake customers, no fake rentals). Optional taxonomy-only category seeding is provided.

---

## Quick Start

### Run Locally
Because ES6 modules and Service Workers require HTTP(S), serve the `medisolle-erp/` folder with any static server:

```bash
# Python
cd medisolle-erp && python3 -m http.server 8080

# Or Node
npx serve medisolle-erp -l 8080
```

Open `http://localhost:8080` in Chrome, Edge, or Safari.

### Deploy to GitHub Pages
All asset paths are strictly relative (`./assets/...`, `./src/...`), so it deploys cleanly on GitHub Pages under either a root domain or repository subpath:

1. Push the repository to GitHub (`main` branch).
2. In **Settings → Pages**, choose **Deploy from a branch** → `main`.
3. Open `https://<username>.github.io/<repo>/medisolle-erp/` and click **Install App** (or Add to Home Screen) to install as a PWA.

---

## Role-Based Access Control (RBAC)

| Capability | Admin (`admin`) | Employee (`staff`) |
| --- | :---: | :---: |
| Counter Rental Desk & Quotations | Yes | Yes |
| Live Equipment Availability & QR Scan | Yes | Yes |
| View Acquisition Costs, Profit & ROI Charts | Yes | **Hidden** |
| Create/Edit Equipment & Base Pricing | Yes | **Blocked** |
| Delete Equipment, Customers, Rentals or KYC | Yes | **Blocked** |
| Customer Intake & Local KYC Upload | Yes | Yes |
| Return Check-In & BME Sanitization Checklist | Yes | Yes |
| 72h Due / Overdue WhatsApp Reminder Desk | Yes | Yes |
| GSTR-1 `.xlsx` Tax Export & Audit Log | Yes | **Blocked** |
| Staff User Management, Backup/Restore, Wipe | Yes | **Blocked** |

---

## Paper-Register Excel / CSV Importer

Navigate to **Settings & Vault → Excel Importer** (or click **Import Paper Register** in the sidebar). Download the blank template or upload an existing `.xlsx`, `.xls`, or `.csv` with these columns:

| Column | Required | Notes |
| --- | :---: | --- |
| `Customer_Name` | Yes | Patient, hospital, or clinic name |
| `Phone` | Yes | Valid 10-digit Indian mobile number (`6–9xxxxxxxxx`) |
| `Item_Name` | Yes | Equipment description |
| `Serial_No` | Yes | Unique serial number (duplicates rejected) |
| `Start_Date` | Yes | `DD/MM/YYYY`, `YYYY-MM-DD`, or Excel date serial |
| `Due_Date` | Yes | Must be on or after `Start_Date` |
| `Deposit_Paid` | No | Numeric refundable deposit (`>= 0`) |
| `Rate` | No | Contract rental rate (`>= 0`) |
| `Category`, `Address`, `City`, `State`, `Period`, `Status`, `Acquisition_Cost`, `Notes` | Optional | Auto-creates missing categories & deduplicates customers by SHA-256 phone hash |

---

## Automated Local Folder Backup & Restore

In **Settings & Vault → Local Backup & Restore**:
1. Click **Link Backup Folder** (Chrome/Edge Desktop) and select a secondary local folder (e.g., `D:\Medisolle_Backups` or a USB drive).
2. Timestamped JSON snapshots save automatically on:
   - **App Startup** (silent write when permission is active)
   - **Critical Writes** (toggleable)
   - **Backup & Exit / Logout** (plus `beforeunload` warning when unbacked-up changes exist)
3. On browsers without File System Access API support (Firefox/Safari/Mobile), backups download automatically as standard `.json` files.
4. Use **1-Click Restore from JSON** to validate and restore all 8 `IndexedDB` stores atomically.

---

## Security Architecture

- **User Auth:** Unique per-user 128-bit random salt + `PBKDF2-SHA256` (10,000 iterations).
- **Customer PII & KYC Vault:** Encrypted with AES-256 using a random 256-bit Data Encryption Key (DEK). Optionally protect the DEK with a custom **Vault Passphrase** under *Settings → Encryption & Danger Zone* (leave blank for seamless shop-PC staff logins).
- **Important Note:** Browser-local encryption protects resting JSON backups and casual database inspection; it cannot replace OS-level device security or protect against someone with full unlocked session access. Keep regular offline JSON backups in a separate drive.

---

## Project Structure

```text
medisolle-erp/
├── index.html                  # App shell + self-hosted vendor loader
├── manifest.json               # PWA manifest
├── sw.js                       # Offline-first Service Worker
├── README.md
├── assets/
│   ├── css/styles.css          # Brand tokens, responsive sidebar + bottom nav, light/dark themes
│   ├── img/                    # SVG Medisolle logo/mark + 192/512/maskable PNG icons
│   └── vendor/                 # Self-hosted CryptoJS, Chart.js, SheetJS, jsPDF, AutoTable, QRCode, html5-qrcode
└── src/
    ├── app.js                  # SPA router, RBAC gatekeeper, shell & backup hooks
    ├── db/
    │   ├── indexeddb.js        # 8-store encrypted IndexedDB engine
    │   ├── backup.js           # File System Access API auto-backup & JSON restore
    │   └── importer.js         # SheetJS paper-register importer & template generator
    ├── modules/
    │   ├── auth.js             # First-time setup wizard, login, RBAC matrix, staff CRUD
    │   ├── dashboard.js        # Role-aware KPIs & Chart.js executive graphs
    │   ├── equipment.js        # Fleet CRUD, dynamic categories, PNG QR labels & camera scanner
    │   ├── customers.js        # CRM, 10-digit validation, encrypted KYC Vault
    │   ├── rentals.js          # Multi-item cart, GST engine, return reconciliation & PDFs
    │   ├── alerts.js           # 72h due / overdue tracker & wa.me WhatsApp reminders
    │   ├── maintenance.js      # BME sanitization checklists, repair logs & Google Maps logistics
    │   └── reports.js          # GSTR-1 Excel export, audit log, settings & vault controls
    └── utils/
        ├── config.js           # Medisolle defaults, states, HSN/SAC codes, checklist items
        ├── crypto.js           # AES-256 vault & PBKDF2-SHA256 hashing
        ├── formatters.js       # INR en-IN formatting, ddMMYYhhmm IDs, validators, deep links
        ├── gst.js              # Pure Indian GST & return settlement calculator
        ├── icons.js            # Crisp inline SVG icon library
        ├── pdf.js              # jsPDF Invoice, Quotation & Delivery Challan with UPI QR
        └── ui.js               # Accessible stacked modals, toasts, confirms, image compression
```

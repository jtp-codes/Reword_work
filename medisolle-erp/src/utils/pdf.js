/**
 * Client-Side PDF Generator (jsPDF + jsPDF-AutoTable + QRCode)
 * Generates branded Medisolle documents:
 *  1. GST Tax Invoice (with embedded UPI payment QR code & Indian amount in words)
 *  2. Pro-Forma Quotation
 *  3. Delivery Challan / Gate Pass
 *
 * Uses `Rs. ` with Indian comma grouping so built-in Helvetica renders cleanly with zero encoding glitches.
 */

import { amountToIndianWords, formatDate, formatINRPlain } from './formatters.js';

/** Generate genuine crisp PNG QR data URL using vendored qrcode-generator + offscreen canvas */
export function generateQRDataURL(text, cellSize = 6, margin = 2, errorLevel = 'M') {
    if (typeof window.qrcode !== 'function') {
        throw new Error('QR code library not loaded.');
    }
    const qr = window.qrcode(0, errorLevel);
    qr.addData(String(text || ''));
    qr.make();
    const count = qr.getModuleCount();
    const px = (count + margin * 2) * cellSize;
    if (typeof document !== 'undefined') {
        const canvas = document.createElement('canvas');
        canvas.width = px;
        canvas.height = px;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, px, px);
        ctx.fillStyle = '#000000';
        for (let r = 0; r < count; r++) {
            for (let c = 0; c < count; c++) {
                if (qr.isDark(r, c)) {
                    ctx.fillRect((c + margin) * cellSize, (r + margin) * cellSize, cellSize, cellSize);
                }
            }
        }
        return canvas.toDataURL('image/png');
    }
    return qr.createDataURL(cellSize, margin);
}

/** Draw QR code onto an HTML canvas with custom Medisolle colors */
export function renderQRToCanvas(canvas, text, size = 240, darkColor = '#003BA3', lightColor = '#FFFFFF') {
    const qr = window.qrcode(0, 'H');
    qr.addData(String(text || ''));
    qr.make();
    const count = qr.getModuleCount();
    const margin = 3;
    const totalCells = count + margin * 2;
    const cell = size / totalCells;

    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = lightColor;
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = darkColor;

    for (let r = 0; r < count; r++) {
        for (let c = 0; c < count; c++) {
            if (qr.isDark(r, c)) {
                ctx.fillRect(
                    Math.floor((c + margin) * cell),
                    Math.floor((r + margin) * cell),
                    Math.ceil(cell),
                    Math.ceil(cell)
                );
            }
        }
    }
    return canvas;
}

/** Build standard NPCI UPI payment URI */
export function buildUPIUri({ upiId, payeeName = 'Medisolle', amount = 0, note = '' }) {
    const pa = encodeURIComponent(String(upiId || '').trim());
    const pn = encodeURIComponent(String(payeeName || 'Medisolle').trim());
    const amt = Number(amount) > 0 ? `&am=${Number(amount).toFixed(2)}` : '';
    const tn = note ? `&tn=${encodeURIComponent(String(note).slice(0, 50))}` : '';
    return `upi://pay?pa=${pa}&pn=${pn}${amt}&cu=INR${tn}`;
}

function getJsPDF() {
    const ctor = window.jspdf?.jsPDF || window.jsPDF;
    if (!ctor) throw new Error('jsPDF library failed to load.');
    return ctor;
}

function runAutoTable(doc, options) {
    if (typeof doc.autoTable === 'function') {
        doc.autoTable(options);
    } else if (typeof window.jspdfAutoTable?.autoTable === 'function') {
        window.jspdfAutoTable.autoTable(doc, options);
    } else if (typeof window.autoTable === 'function') {
        window.autoTable(doc, options);
    } else {
        throw new Error('jsPDF AutoTable plugin failed to load.');
    }
    return doc.lastAutoTable?.finalY || 140;
}

/** Clean ASCII-safe text for jsPDF Helvetica */
function safePdfText(val) {
    return String(val ?? '')
        .replace(/₹/g, 'Rs. ')
        .replace(/[\u2013\u2014]/g, '-')
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/[\u201C\u201D]/g, '"')
        .replace(/[^\x20-\x7E\n\r\t]/g, '');
}

/** Draw Medisolle vector logo badge + shop header band */
function drawBrandedHeader(doc, shop, docBadge, docNumber, docDate) {
    const pageW = doc.internal.pageSize.getWidth();

    // Top accent bar
    doc.setFillColor(0, 82, 204);
    doc.rect(0, 0, pageW, 30, 'F');
    doc.setFillColor(0, 168, 150);
    doc.rect(0, 30, pageW, 2.2, 'F');

    // White emblem square
    doc.setFillColor(255, 255, 255);
    doc.roundedRect(14, 5.5, 19, 19, 3.5, 3.5, 'F');

    // Stylized M
    doc.setDrawColor(0, 82, 204);
    doc.setLineWidth(1.4);
    doc.setLineCap('round');
    doc.setLineJoin('round');
    doc.lines([[0, -10], [4.5, 5.5], [4.5, -5.5], [0, 10]], 18.5, 20);
    // Teal dot
    doc.setFillColor(0, 168, 150);
    doc.circle(29.8, 20.5, 1.4, 'F');

    // Brand Title
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(17);
    doc.text(safePdfText(shop.business_name || 'MEDISOLLE').toUpperCase(), 37, 13.5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.text(safePdfText(shop.subtitle || 'Surgical & Pharmaceutical Distributors'), 37, 19);
    doc.setFont('helvetica', 'italic');
    doc.setTextColor(196, 232, 255);
    doc.text(safePdfText(shop.tagline || 'Keeping Hopes Alive'), 37, 23.5);

    // Right document badge
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text(safePdfText(docBadge), pageW - 14, 12.5, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.text(safePdfText(`No: ${docNumber}`), pageW - 14, 18.5, { align: 'right' });
    doc.text(safePdfText(`Date: ${docDate}`), pageW - 14, 23.5, { align: 'right' });

    // Shop details strip below banner
    doc.setFillColor(241, 245, 252);
    doc.rect(0, 32.2, pageW, 13, 'F');
    doc.setTextColor(31, 41, 55);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    const addr = `${shop.address_line1 || ''}, ${shop.address_line2 || ''} - ${shop.pincode || ''}`;
    doc.text(safePdfText(addr), 14, 37.5);
    const contactLine = [
        `Helpline: ${shop.phone_primary || ''}${shop.phone_secondary ? ' / ' + shop.phone_secondary : ''}`,
        shop.email ? `Email: ${shop.email}` : '',
        shop.owners ? `Proprietors: ${shop.owners}` : ''
    ].filter(Boolean).join('   |   ');
    doc.text(safePdfText(contactLine), 14, 42);

    if (shop.gstin) {
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(0, 59, 163);
        doc.text(safePdfText(`GSTIN: ${shop.gstin} (${shop.state || 'Maharashtra'} - ${shop.state_code || '27'})`), pageW - 14, 39.5, { align: 'right' });
    } else {
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(75, 85, 99);
        doc.text(safePdfText(`State: ${shop.state || 'Maharashtra'} (${shop.state_code || '27'})`), pageW - 14, 39.5, { align: 'right' });
    }

    return 50;
}

function drawFooter(doc, shop, note = 'Thank you for trusting Medisolle — Keeping Hopes Alive.') {
    const pageCount = doc.internal.getNumberOfPages();
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    for (let i = 1; i <= pageCount; i++) {
        doc.setPage(i);
        doc.setDrawColor(226, 232, 240);
        doc.line(14, pageH - 14, pageW - 14, pageH - 14);
        doc.setFont('helvetica', 'italic');
        doc.setFontSize(7.2);
        doc.setTextColor(100, 116, 139);
        doc.text(safePdfText(note), 14, pageH - 9);
        doc.setFont('helvetica', 'normal');
        doc.text(safePdfText(`${shop.business_name || 'Medisolle'} | ${shop.phone_primary || ''} | Page ${i} of ${pageCount}`), pageW - 14, pageH - 9, { align: 'right' });
    }
}

function drawPartyBoxes(doc, y, leftTitle, leftLines, rightTitle, rightLines) {
    const pageW = doc.internal.pageSize.getWidth();
    const boxW = (pageW - 34) / 2;

    doc.setDrawColor(203, 213, 225);
    doc.setFillColor(255, 255, 255);
    const maxLines = Math.max(leftLines.length, rightLines.length, 3);
    const boxH = 10 + maxLines * 4.6 + 3;

    doc.roundedRect(14, y, boxW, boxH, 2, 2, 'FD');
    doc.roundedRect(14 + boxW + 6, y, boxW, boxH, 2, 2, 'FD');

    doc.setFillColor(230, 240, 255);
    doc.rect(14, y, boxW, 7, 'F');
    doc.rect(14 + boxW + 6, y, boxW, 7, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(0, 59, 163);
    doc.text(safePdfText(leftTitle), 17, y + 4.8);
    doc.text(safePdfText(rightTitle), 17 + boxW + 6, y + 4.8);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.2);
    doc.setTextColor(31, 41, 55);
    leftLines.forEach((line, idx) => {
        if (idx === 0) doc.setFont('helvetica', 'bold');
        else doc.setFont('helvetica', 'normal');
        const wrapped = doc.splitTextToSize(safePdfText(line), boxW - 6);
        doc.text(wrapped[0] || '', 17, y + 12 + idx * 4.6);
    });

    rightLines.forEach((line, idx) => {
        doc.setFont('helvetica', idx === 0 ? 'bold' : 'normal');
        const wrapped = doc.splitTextToSize(safePdfText(line), boxW - 6);
        doc.text(wrapped[0] || '', 17 + boxW + 6, y + 12 + idx * 4.6);
    });

    return y + boxH + 6;
}

/**
 * 1. Generate Tax Invoice or Pro-Forma Quotation PDF
 */
export function generateInvoiceOrQuotationPDF({ rental, customer, shop, docType = 'INVOICE', download = true }) {
    const JsPDF = getJsPDF();
    const doc = new JsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const pageW = doc.internal.pageSize.getWidth();
    const isQuote = docType === 'QUOTATION';

    const docBadge = isQuote ? 'PRO-FORMA QUOTATION' : (rental.gst_applicable ? 'TAX INVOICE' : 'BILL OF SUPPLY / RECEIPT');
    const docNumber = isQuote
        ? (rental.quotation_no || `${shop.quotation_prefix || 'QT'}-${rental.rental_id || 'DRAFT'}`)
        : (rental.invoice_no || `${shop.invoice_prefix || 'INV'}-${rental.rental_id}`);
    const docDate = formatDate(rental.invoice_date || rental.created_at || new Date());

    let y = drawBrandedHeader(doc, shop, docBadge, docNumber, docDate);

    // Party & Contract Summary boxes
    const custLines = [
        customer?.customer_name || rental.customer_name || 'Customer',
        customer?.contact_person ? `Attn: ${customer.contact_person}` : null,
        customer?.phone ? `Phone: +91 ${customer.phone}` : null,
        customer?.address ? customer.address : null,
        [customer?.city, customer?.state ? `${customer.state}${customer.state_code ? ' (' + customer.state_code + ')' : ''}` : '', customer?.pincode].filter(Boolean).join(', ') || null,
        customer?.gstin ? `GSTIN: ${customer.gstin}` : 'GSTIN: Unregistered / B2C'
    ].filter(Boolean);

    const metaLines = [
        `Ref ID: ${rental.rental_id || 'Draft Proposal'}`,
        `Period: ${rental.rental_period || 'Custom'} (${rental.duration || 1} ${rental.rental_period === 'Weekly' ? 'wk' : rental.rental_period === 'Monthly' ? 'mo' : 'day'}${(rental.duration || 1) > 1 ? 's' : ''})`,
        `Start Date: ${formatDate(rental.start_date)}`,
        `${isQuote ? 'Proposed End' : 'Due Date'}: ${formatDate(rental.end_date)}`,
        `Supply Type: ${rental.supply_type || 'INTRA-STATE'}`,
        isQuote ? 'Validity: 7 Days from Quotation Date' : `Payment Status: ${rental.payment_status || 'Pending'}`
    ];

    y = drawPartyBoxes(doc, y, isQuote ? 'QUOTATION FOR' : 'BILL TO', custLines, isQuote ? 'PROPOSAL DETAILS' : 'CONTRACT DETAILS', metaLines);

    // Line items table
    const unitLabel = rental.rental_period === 'Weekly' ? 'Wk' : rental.rental_period === 'Monthly' ? 'Mo' : 'Day';
    const rows = [];
    let sno = 1;
    (rental.rental_items || []).forEach(item => {
        rows.push([
            String(sno++),
            safePdfText(`${item.equipment_name}\nS/N: ${item.serial_number || 'N/A'} | ID: ${item.equipment_id || 'N/A'}`),
            safePdfText(item.hsn_sac || rental.hsn_sac || shop.default_sac_rental || '9973'),
            safePdfText(`${item.duration || rental.duration || 1} ${item.is_addon ? 'Qty' : unitLabel}`),
            formatINRPlain(item.rental_rate || 0),
            formatINRPlain(item.subtotal || 0)
        ]);
    });

    y = runAutoTable(doc, {
        startY: y,
        head: [['#', 'Equipment / Service Description', 'HSN/SAC', 'Qty / Dur.', 'Rate', 'Amount']],
        body: rows.length > 0 ? rows : [['1', 'No items', '-', '-', 'Rs. 0.00', 'Rs. 0.00']],
        theme: 'grid',
        margin: { left: 14, right: 14 },
        headStyles: { fillColor: [0, 82, 204], textColor: 255, fontSize: 8.5, halign: 'left' },
        styles: { fontSize: 8.2, cellPadding: 3, textColor: [31, 41, 55], lineColor: [226, 232, 240] },
        columnStyles: {
            0: { cellWidth: 9, halign: 'center' },
            1: { cellWidth: 78 },
            2: { cellWidth: 20, halign: 'center' },
            3: { cellWidth: 22, halign: 'center' },
            4: { cellWidth: 26, halign: 'right' },
            5: { cellWidth: 27, halign: 'right', fontStyle: 'bold' }
        }
    }) + 6;

    // Totals + Payment QR layout (side by side)
    const totalsW = 84;
    const totalsX = pageW - 14 - totalsW;
    const startTotalsY = y;

    // Check page break
    if (y > 205) {
        doc.addPage();
        y = 20;
    }

    const summaryBody = [
        ['Equipment / Service Subtotal', formatINRPlain(rental.equipment_total || 0)]
    ];
    if ((rental.discount || 0) > 0) {
        summaryBody.push(['Less: Discount', `- ${formatINRPlain(rental.discount)}`]);
    }
    if ((rental.delivery_charges || 0) > 0) {
        summaryBody.push(['Add: Delivery / Installation', formatINRPlain(rental.delivery_charges)]);
    }
    summaryBody.push(['Taxable Value', formatINRPlain(rental.taxable_value ?? rental.grand_total ?? 0)]);

    if (rental.gst_applicable && (rental.gst_amount || 0) > 0) {
        if (rental.supply_type === 'INTER-STATE') {
            summaryBody.push([`IGST @ ${rental.igst_rate || rental.gst_rate || 18}%`, formatINRPlain(rental.igst_amount || rental.gst_amount)]);
        } else {
            summaryBody.push([`CGST @ ${rental.cgst_rate || (rental.gst_rate || 18) / 2}%`, formatINRPlain(rental.cgst_amount || (rental.gst_amount / 2))]);
            summaryBody.push([`SGST @ ${rental.sgst_rate || (rental.gst_rate || 18) / 2}%`, formatINRPlain(rental.sgst_amount || (rental.gst_amount / 2))]);
        }
    } else if (rental.gst_applicable) {
        summaryBody.push(['GST (Exempt / 0%)', 'Rs. 0.00']);
    }

    summaryBody.push(['INVOICE GRAND TOTAL', formatINRPlain(rental.grand_total || 0)]);

    const deposit = Number(rental.security_deposit || 0);
    if (deposit > 0) {
        summaryBody.push(['Security Deposit (Refundable, Non-Tax)', formatINRPlain(deposit)]);
    }
    const totalPayable = Number(rental.grand_total || 0) + deposit;
    const paid = Number(rental.amount_paid || 0);
    const balanceDue = Math.max(0, totalPayable - paid);

    if (!isQuote && paid > 0) {
        summaryBody.push(['Less: Amount Paid', `- ${formatINRPlain(paid)}`]);
        summaryBody.push(['BALANCE DUE', formatINRPlain(balanceDue)]);
    }

    const finalTotalsY = runAutoTable(doc, {
        startY: y,
        margin: { left: totalsX, right: 14 },
        tableWidth: totalsW,
        body: summaryBody,
        theme: 'plain',
        styles: { fontSize: 8.2, cellPadding: 2.1, textColor: [31, 41, 55] },
        columnStyles: {
            0: { cellWidth: 53 },
            1: { cellWidth: 31, halign: 'right' }
        },
        didParseCell: (data) => {
            const label = String(data.row.raw?.[0] || '');
            if (label === 'INVOICE GRAND TOTAL') {
                data.cell.styles.fillColor = [0, 82, 204];
                data.cell.styles.textColor = 255;
                data.cell.styles.fontStyle = 'bold';
                data.cell.styles.fontSize = 8.8;
            } else if (label === 'BALANCE DUE') {
                data.cell.styles.fillColor = [254, 243, 199];
                data.cell.styles.textColor = [146, 64, 14];
                data.cell.styles.fontStyle = 'bold';
            } else if (label.startsWith('Security Deposit')) {
                data.cell.styles.fillColor = [224, 245, 243];
                data.cell.styles.textColor = [0, 102, 92];
                data.cell.styles.fontStyle = 'italic';
            } else if (label === 'Taxable Value') {
                data.cell.styles.fontStyle = 'bold';
                data.cell.styles.lineWidth = { top: 0.2 };
                data.cell.styles.lineColor = [203, 213, 225];
            }
        }
    });

    // Left column: Amount in Words + UPI QR + Bank Details
    let leftY = startTotalsY;
    const leftW = pageW - 34 - totalsW;

    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    const wordsText = doc.splitTextToSize(safePdfText(amountToIndianWords(rental.grand_total || 0)), leftW - 6);
    const wordsBoxH = 8 + wordsText.length * 4;
    doc.roundedRect(14, leftY, leftW, wordsBoxH, 2, 2, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(100, 116, 139);
    doc.text('AMOUNT IN WORDS (EXCL. DEPOSIT)', 17, leftY + 4.5);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.2);
    doc.setTextColor(15, 23, 42);
    doc.text(wordsText, 17, leftY + 9);
    leftY += wordsBoxH + 4;

    // UPI QR block
    const qrAmount = isQuote ? totalPayable : (balanceDue > 0 ? balanceDue : totalPayable);
    if (shop.upi_id && shop.upi_id.trim()) {
        try {
            const upiUri = buildUPIUri({
                upiId: shop.upi_id,
                payeeName: shop.upi_payee_name || shop.business_name || 'Medisolle',
                amount: qrAmount,
                note: docNumber
            });
            const qrUrl = generateQRDataURL(upiUri, 5, 2, 'M');
            doc.roundedRect(14, leftY, leftW, 30, 2, 2, 'FD');
            doc.addImage(qrUrl, 'PNG', 16.5, leftY + 2.5, 25, 25);
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(8.5);
            doc.setTextColor(0, 82, 204);
            doc.text('Scan & Pay via UPI', 45, leftY + 9);
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(7.8);
            doc.setTextColor(55, 65, 81);
            doc.text(safePdfText(`UPI ID: ${shop.upi_id}`), 45, leftY + 14.5);
            doc.text(safePdfText(`Amount: ${formatINRPlain(qrAmount)}`), 45, leftY + 19.5);
            doc.setFontSize(6.8);
            doc.setTextColor(100, 116, 139);
            doc.text('GPay / PhonePe / Paytm / BHIM', 45, leftY + 24.5);
            leftY += 34;
        } catch {
            // Skip QR gracefully if library unavailable
        }
    }

    // Bank details (if configured)
    if (shop.bank_name || shop.bank_account) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.8);
        doc.setTextColor(0, 59, 163);
        doc.text('BANK DETAILS', 14, leftY + 3);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.6);
        doc.setTextColor(55, 65, 81);
        const bankLines = [
            shop.bank_name ? `Bank: ${shop.bank_name}${shop.bank_branch ? ' (' + shop.bank_branch + ')' : ''}` : null,
            shop.bank_account ? `A/C No: ${shop.bank_account}` : null,
            shop.bank_ifsc ? `IFSC: ${shop.bank_ifsc}` : null
        ].filter(Boolean);
        bankLines.forEach((line, i) => doc.text(safePdfText(line), 14, leftY + 7.5 + i * 3.9));
        leftY += 8 + bankLines.length * 4;
    }

    y = Math.max(finalTotalsY, leftY) + 8;

    // Terms & Conditions
    if (y > 235) {
        doc.addPage();
        y = 20;
    }
    doc.setDrawColor(226, 232, 240);
    doc.line(14, y, pageW - 14, y);
    y += 5;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(0, 59, 163);
    doc.text('TERMS & CONDITIONS', 14, y);
    y += 4;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(71, 85, 105);
    const termsText = doc.splitTextToSize(safePdfText(shop.invoice_terms || ''), pageW - 28);
    doc.text(termsText, 14, y);
    y += termsText.length * 3.3 + 12;

    if (y > 265) {
        doc.addPage();
        y = 25;
    }

    // Signatures
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(55, 65, 81);
    doc.line(14, y + 10, 74, y + 10);
    doc.text('Customer / Receiver Signature', 14, y + 14.5);

    doc.line(pageW - 74, y + 10, pageW - 14, y + 10);
    doc.setFont('helvetica', 'bold');
    doc.text(safePdfText(`For ${shop.business_name || 'Medisolle'}`), pageW - 14, y + 2, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    doc.text('Authorised Signatory', pageW - 14, y + 14.5, { align: 'right' });

    drawFooter(
        doc,
        shop,
        isQuote
            ? 'Pro-Forma Quotation only — NOT a Tax Invoice. Equipment remains unreserved until confirmation.'
            : 'Computer-generated document. Security deposit is held separately as a refundable non-taxable liability.'
    );

    const filename = `${docNumber.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`;
    if (download) doc.save(filename);
    return { doc, filename };
}

/**
 * 2. Generate Delivery Challan / Gate Pass PDF
 */
export function generateDeliveryChallanPDF({ rental, customer, shop, download = true }) {
    const JsPDF = getJsPDF();
    const doc = new JsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const pageW = doc.internal.pageSize.getWidth();

    const docNumber = rental.challan_no || `${shop.challan_prefix || 'DC'}-${rental.rental_id}`;
    const docDate = formatDate(new Date());

    let y = drawBrandedHeader(doc, shop, 'DELIVERY CHALLAN / GATE PASS', docNumber, docDate);

    const destLines = [
        customer?.customer_name || rental.customer_name || 'Customer',
        customer?.contact_person ? `Attn: ${customer.contact_person}` : null,
        customer?.phone ? `Mobile: +91 ${customer.phone}` : null,
        customer?.address || 'Address on file',
        [customer?.city, customer?.state, customer?.pincode].filter(Boolean).join(', ') || null
    ].filter(Boolean);

    const dispatchLines = [
        `Rental Contract: ${rental.rental_id}`,
        `Dispatch Date: ${formatDate(rental.start_date)}`,
        `Expected Return: ${formatDate(rental.end_date)}`,
        `Duration: ${rental.duration || 1} ${rental.rental_period || 'Days'}`,
        `Security Deposit: ${formatINRPlain(rental.security_deposit || 0)}`,
        `Issued By: ${rental.created_by || 'Medisolle Staff'}`
    ];

    y = drawPartyBoxes(doc, y, 'DELIVER TO', destLines, 'DISPATCH DETAILS', dispatchLines);

    const rows = (rental.rental_items || []).map((item, idx) => [
        String(idx + 1),
        safePdfText(item.equipment_id || 'ADDON'),
        safePdfText(item.equipment_name),
        safePdfText(item.serial_number || '—'),
        safePdfText(item.is_addon ? String(item.duration || 1) : '1'),
        'Sanitized / OK'
    ]);

    y = runAutoTable(doc, {
        startY: y,
        head: [['#', 'Asset ID', 'Equipment / Item Description', 'Serial Number', 'Qty', 'Pre-Dispatch Check']],
        body: rows.length ? rows : [['1', '-', 'No items', '-', '-', '-']],
        theme: 'grid',
        margin: { left: 14, right: 14 },
        headStyles: { fillColor: [0, 168, 150], textColor: 255, fontSize: 8.5 },
        styles: { fontSize: 8.3, cellPadding: 3.2, textColor: [31, 41, 55] },
        columnStyles: {
            0: { cellWidth: 9, halign: 'center' },
            1: { cellWidth: 30 },
            2: { cellWidth: 66 },
            3: { cellWidth: 34 },
            4: { cellWidth: 12, halign: 'center' },
            5: { cellWidth: 31, halign: 'center' }
        }
    }) + 8;

    // Accessories & handover checklist
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(0, 59, 163);
    doc.text('HANDOVER & ACCESSORIES CHECKLIST', 14, y);
    y += 5;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.2);
    doc.setTextColor(31, 41, 55);
    const checks = [
        '[  ] Equipment powered on & demonstrated to patient / attendant',
        '[  ] Power adapter / cord / battery backup handed over',
        '[  ] Tubing / mask / humidifier / filter kit sealed & handed over',
        '[  ] Operating instructions & emergency helpline (+91 9820141131) explained',
        '[  ] Valid ID proof & prescription copy verified at delivery'
    ];
    checks.forEach((line, i) => doc.text(line, 16, y + i * 5.2));
    y += checks.length * 5.2 + 8;

    if (rental.notes) {
        doc.setFont('helvetica', 'bold');
        doc.text('NOTES / INSTRUCTIONS:', 14, y);
        doc.setFont('helvetica', 'normal');
        const notes = doc.splitTextToSize(safePdfText(rental.notes), pageW - 28);
        doc.text(notes, 14, y + 4.5);
        y += 6 + notes.length * 4;
    }

    y += 14;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.line(14, y, 72, y);
    doc.text('Medisolle Dispatch Officer', 14, y + 4.5);
    doc.line(pageW / 2 - 28, y, pageW / 2 + 28, y);
    doc.text('Delivery Executive', pageW / 2, y + 4.5, { align: 'center' });
    doc.line(pageW - 72, y, pageW - 14, y);
    doc.text('Customer / Receiver (Name & Time)', pageW - 14, y + 4.5, { align: 'right' });

    doc.setFont('helvetica', 'italic');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
        safePdfText('Received above medical equipment in good working & sanitized condition. I agree to return all items on or before the due date.'),
        14,
        y + 13
    );

    drawFooter(doc, shop, 'Delivery Gate Pass — Non-financial custody document. Keep a copy with the unit during dispatch.');

    const filename = `${docNumber.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`;
    if (download) doc.save(filename);
    return { doc, filename };
}

import PDFDocument from 'pdfkit';
import { createRequire } from 'node:module';

// SCRUM-61: the invoice PDF is drawn only from the stored invoice snapshot
// (SCRUM-60), so later profile, price or catalogue changes never alter it.
// PDF standard fonts cannot draw Turkish letters such as ş, ğ and ı, so the
// DejaVu Sans font is embedded.

const require = createRequire(import.meta.url);
export const FONT = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
export const BOLD_FONT =
  require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf');

const money = (value) =>
  `${Number(value).toLocaleString('tr-TR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} TRY`;

const day = (value) => {
  const d = value instanceof Date ? value : new Date(value);
  return d.toISOString().slice(0, 10);
};

/**
 * The text content of the invoice, separate from the drawing so it can be
 * tested directly. Amounts are summed in cents to avoid float drift.
 */
export function invoiceContent(invoice) {
  const rows = invoice.items.map((item) => ({
    code: item.id,
    name: item.name,
    qty: item.qty,
    price: money(item.price),
    total: money((Math.round(item.price * 100) * item.qty) / 100),
  }));
  return {
    title: `Invoice ${invoice.invoiceNumber}`,
    seller: ['Takıştır', 'Online accessory store'],
    details: [
      ['Invoice number', invoice.invoiceNumber],
      ['Order', invoice.id ?? ''],
      ['Date', day(invoice.date)],
      ['Customer', invoice.customerName],
      ['E-mail', invoice.customerEmail],
      ['Tax ID', invoice.taxId || '-'],
      ['Delivery address', invoice.address],
      ...(invoice.cardLast4
        ? [['Paid with card', `**** ${invoice.cardLast4}`]]
        : []),
    ],
    rows,
    total: money(invoice.total),
  };
}

/** Returns the invoice as a PDF file (Buffer). */
export function renderInvoicePdf(invoice) {
  const content = invoiceContent(invoice);
  const doc = new PDFDocument({
    size: 'A4',
    margin: 50,
    info: { Title: content.title, Author: 'Takıştır' },
  });
  const chunks = [];
  doc.on('data', (chunk) => chunks.push(chunk));
  const done = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  doc.registerFont('regular', FONT);
  doc.registerFont('bold', BOLD_FONT);

  doc.font('bold').fontSize(20).text(content.seller[0]);
  doc.font('regular').fontSize(10).fillColor('#555').text(content.seller[1]);
  doc.moveDown(1.5).fillColor('#000');
  doc.font('bold').fontSize(16).text(content.title);
  doc.moveDown(0.5).fontSize(10);
  for (const [label, value] of content.details) {
    doc.font('bold').text(`${label}: `, { continued: true });
    doc.font('regular').text(String(value));
  }

  // Item table
  doc.moveDown(1.5);
  const x = { name: 50, qty: 300, price: 345, total: 445 };
  const header = (y) => {
    doc.font('bold').fontSize(10);
    doc.text('Product', x.name, y);
    doc.text('Qty', x.qty, y, { width: 40, align: 'right' });
    doc.text('Unit price', x.price, y, { width: 95, align: 'right' });
    doc.text('Amount', x.total, y, { width: 100, align: 'right' });
    doc
      .moveTo(50, y + 15)
      .lineTo(545, y + 15)
      .stroke();
    return y + 22;
  };
  let y = header(doc.y);
  doc.font('regular');
  for (const row of content.rows) {
    const label = `${row.name} (${row.code})`;
    const height = doc.heightOfString(label, { width: 240 });
    if (y + height > 760) {
      doc.addPage();
      y = header(50);
      doc.font('regular');
    }
    doc.text(label, x.name, y, { width: 240 });
    doc.text(String(row.qty), x.qty, y, { width: 40, align: 'right' });
    doc.text(row.price, x.price, y, { width: 95, align: 'right' });
    doc.text(row.total, x.total, y, { width: 100, align: 'right' });
    y += height + 6;
  }
  doc
    .moveTo(300, y + 2)
    .lineTo(545, y + 2)
    .stroke();
  doc.font('bold').fontSize(12);
  doc.text('Total', x.qty - 40, y + 10, { width: 80, align: 'right' });
  doc.text(content.total, 385, y + 10, {
    width: 160,
    align: 'right',
  });
  doc
    .font('regular')
    .fontSize(8)
    .fillColor('#555')
    .text(
      'Demo store invoice. The payment was confirmed by the mock bank.',
      50,
      780,
      { align: 'center', width: 495 },
    );
  doc.end();
  return done;
}

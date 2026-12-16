import PDFDocument from 'pdfkit';

export interface PdfBusinessInfo {
  name?: string | null;
  merchantName?: string | null;
  mandiName?: string | null;
  address?: string | null;
  mobile?: string | null;
  gstNumber?: string | null;
}

export interface PdfColumn {
  header: string;
  key: string;
  /** Relative width weight (defaults to 1). */
  width?: number;
  align?: 'left' | 'center' | 'right';
}

export interface PdfDocumentOptions {
  title: string;
  subtitle?: string;
  business?: PdfBusinessInfo | null;
  landscape?: boolean;
  meta?: Array<[string, string]>;
  documentNo?: string;
}

const COLORS = {
  dark: '#1B4332',
  primary: '#2E7D32',
  accent: '#E9B949',
  text: '#1F2937',
  muted: '#6B7280',
  border: '#D1D5DB',
  light: '#F3F7F3',
  white: '#FFFFFF',
};

/** Groups a digit string with thousands separators (linear scan, no backtracking regex). */
function groupDigits(intPart: string): string {
  const out: string[] = [];
  for (let i = 0; i < intPart.length; i += 1) {
    if (i > 0 && (intPart.length - i) % 3 === 0) out.push(',');
    out.push(intPart[i]);
  }
  return out.join('');
}

function money(value: any): string {
  const n = Number(value ?? 0);
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n).toFixed(2);
  const [intPart, dec] = abs.split('.');
  const grouped = groupDigits(intPart);
  return `${sign}Rs. ${grouped}.${dec}`;
}

export function formatMoney(value: any): string {
  return money(value);
}

export function formatQty(value: any, digits = 3): string {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return '0';
  return n.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: digits });
}

export function formatDateValue(value: any): string {
  if (!value) return '-';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

/**
 * Small stateful PDFKit helper used for bills, receipts, slips, ledgers and reports.
 * Only built-in PDF fonts are used, so currency is rendered as "Rs.".
 */
export class PdfBuilder {
  private readonly doc: PDFKit.PDFDocument;
  private y = 0;
  private readonly left = 40;
  private readonly rightMargin = 40;
  private readonly bottomMargin = 46;
  private finished = false;

  constructor(private readonly options: PdfDocumentOptions) {
    this.doc = new PDFDocument({
      size: 'A4',
      layout: options.landscape ? 'landscape' : 'portrait',
      margins: { top: 36, bottom: 36, left: this.left, right: this.rightMargin },
      bufferPages: true,
      info: { Title: options.title, Author: options.business?.name || 'Mandi Management System' },
    });
    this.doc.on('error', () => undefined);
    this.drawHeader();
    if (options.meta?.length) this.drawMeta(options.meta);
  }

  private get pageWidth() {
    return this.doc.page.width;
  }

  private get pageHeight() {
    return this.doc.page.height;
  }

  private get contentWidth() {
    return this.pageWidth - this.left - this.rightMargin;
  }

  private get maxY() {
    return this.pageHeight - this.bottomMargin;
  }

  private ensureSpace(height: number) {
    if (this.y + height > this.maxY) {
      this.doc.addPage();
      this.y = 40;
      return true;
    }
    return false;
  }

  private fitText(text: string, width: number, font = 'Helvetica', size = 8.5): string {
    this.doc.font(font).fontSize(size);
    if (this.doc.widthOfString(text) <= width) return text;
    let value = text;
    while (value.length > 1 && this.doc.widthOfString(`${value}...`) > width) {
      value = value.slice(0, -1);
    }
    return `${value}...`;
  }

  private drawHeader() {
    const b = this.options.business || {};
    const barHeight = 62;
    this.doc.rect(0, 0, this.pageWidth, barHeight).fill(COLORS.dark);
    this.doc.rect(0, barHeight, this.pageWidth, 3).fill(COLORS.accent);

    const name = this.fitText(b.name || 'Mandi Management System', this.pageWidth * 0.58, 'Helvetica-Bold', 16);
    this.doc.fillColor(COLORS.white).font('Helvetica-Bold').fontSize(16).text(name, this.left, 14, { lineBreak: false });
    const subParts = [b.merchantName, b.mandiName].filter(Boolean).join(' | ');
    const addr = [subParts, b.address, b.mobile ? `Mobile: ${b.mobile}` : null, b.gstNumber ? `GSTIN: ${b.gstNumber}` : null]
      .filter(Boolean)
      .join(' | ');
    if (addr) {
      this.doc
        .fillColor('#D9E7DC')
        .font('Helvetica')
        .fontSize(8)
        .text(this.fitText(addr, this.pageWidth * 0.58, 'Helvetica', 8), this.left, 36, { lineBreak: false });
    }

    this.doc
      .fillColor(COLORS.white)
      .font('Helvetica-Bold')
      .fontSize(13)
      .text(this.options.title.toUpperCase(), this.pageWidth - this.rightMargin - 230, 16, { width: 230, align: 'right' });
    if (this.options.subtitle || this.options.documentNo) {
      const line = [this.options.subtitle, this.options.documentNo].filter(Boolean).join('  ');
      this.doc
        .fillColor(COLORS.accent)
        .font('Helvetica-Bold')
        .fontSize(9)
        .text(line, this.pageWidth - this.rightMargin - 230, 36, { width: 230, align: 'right' });
    }
    this.y = barHeight + 16;
  }

  private drawMeta(meta: Array<[string, string]>) {
    const cols = meta.length > 4 ? 3 : 2;
    const colW = this.contentWidth / cols;
    let col = 0;
    let rowY = this.y;
    let rowHeight = 16;
    this.doc.fontSize(9);
    for (const [label, value] of meta) {
      const x = this.left + col * colW;
      this.doc.font('Helvetica').fillColor(COLORS.muted).fontSize(8).text(`${label}:`, x, rowY, { lineBreak: false });
      this.doc.font('Helvetica-Bold').fillColor(COLORS.text).fontSize(9).text(String(value ?? '-'), x + 74, rowY - 1, {
        width: colW - 80,
        lineBreak: true,
        ellipsis: true,
        height: 14,
      });
      col += 1;
      if (col >= cols) {
        col = 0;
        rowY += rowHeight;
      }
      if (!value) rowHeight = Math.max(rowHeight, 16);
    }
    this.y = rowY + (col > 0 ? rowHeight : 4);
    this.divider();
  }

  divider(color = COLORS.border) {
    this.doc.moveTo(this.left, this.y).lineTo(this.pageWidth - this.rightMargin, this.y).lineWidth(0.6).strokeColor(color).stroke();
    this.y += 8;
  }

  sectionTitle(title: string) {
    this.ensureSpace(24);
    this.doc.rect(this.left, this.y + 1, 4, 12).fill(COLORS.primary);
    this.doc.fillColor(COLORS.dark).font('Helvetica-Bold').fontSize(10.5).text(title, this.left + 10, this.y, { lineBreak: false });
    this.y += 20;
  }

  paragraph(text: string, options: { size?: number; color?: string; bold?: boolean; align?: 'left' | 'right' | 'center' } = {}) {
    const size = options.size ?? 9;
    this.doc.font(options.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size);
    const height = this.doc.heightOfString(text, { width: this.contentWidth, lineGap: 2 });
    this.ensureSpace(height + 4);
    this.doc
      .fillColor(options.color || COLORS.text)
      .font(options.bold ? 'Helvetica-Bold' : 'Helvetica')
      .fontSize(size)
      .text(text, this.left, this.y, { width: this.contentWidth, align: options.align || 'left', lineGap: 2 });
    this.y += height + 6;
  }

  /** Two-column label/value grid, e.g. party details. */
  keyValues(pairs: Array<[string, string]>, columns = 2) {
    const cols = Math.max(1, columns);
    const gap = 12;
    const colW = (this.contentWidth - gap * (cols - 1)) / cols;
    const labelW = Math.min(82, colW * 0.42);
    let index = 0;
    while (index < pairs.length) {
      const rowPairs = pairs.slice(index, index + cols);
      this.ensureSpace(20);
      rowPairs.forEach(([label, value], c) => {
        const x = this.left + c * (colW + gap);
        this.doc.font('Helvetica').fontSize(8).fillColor(COLORS.muted).text(label, x, this.y, { lineBreak: false });
        const val = this.fitText(String(value ?? '-'), colW - labelW - 4, 'Helvetica-Bold', 9);
        this.doc.font('Helvetica-Bold').fontSize(9).fillColor(COLORS.text).text(val, x + labelW, this.y - 1, { lineBreak: false });
      });
      this.y += 17;
      index += cols;
    }
    this.y += 4;
  }

  table(columns: PdfColumn[], rows: Array<Record<string, any>>, options: { totals?: Record<string, any>; emptyText?: string } = {}) {
    if (!columns.length) return;
    const weights = columns.map((c) => c.width ?? 1);
    const totalWeight = weights.reduce((a, b) => a + b, 0);
    const widths = weights.map((w) => (w / totalWeight) * this.contentWidth);
    const xs: number[] = [];
    let cursor = this.left;
    for (const w of widths) {
      xs.push(cursor);
      cursor += w;
    }

    const drawHeaderRow = () => {
      const headerH = 22;
      this.doc.rect(this.left, this.y, this.contentWidth, headerH).fill(COLORS.dark);
      columns.forEach((col, i) => {
        const padding = 4;
        const text = this.fitText(col.header, widths[i] - padding * 2, 'Helvetica-Bold', 8);
        this.doc.fillColor(COLORS.white).font('Helvetica-Bold').fontSize(8);
        const align = col.align || 'left';
        if (align === 'left') this.doc.text(text, xs[i] + padding, this.y + 7, { width: widths[i] - padding * 2, align: 'left', lineBreak: false });
        else this.doc.text(text, xs[i] + padding, this.y + 7, { width: widths[i] - padding * 2, align, lineBreak: false });
      });
      this.y += headerH;
    };

    drawHeaderRow();

    if (!rows.length) {
      this.ensureSpace(26);
      this.doc.rect(this.left, this.y, this.contentWidth, 24).fill(COLORS.light);
      this.doc.fillColor(COLORS.muted).font('Helvetica-Oblique').fontSize(8.5).text(options.emptyText || 'No records found', this.left, this.y + 7, {
        width: this.contentWidth,
        align: 'center',
        lineBreak: false,
      });
      this.y += 24;
    }

    rows.forEach((row, rowIndex) => {
      const cellTexts = columns.map((col) => {
        const raw = row[col.key];
        return raw === null || raw === undefined || raw === '' ? '-' : String(raw);
      });
      let maxHeight = 18;
      cellTexts.forEach((text, i) => {
        this.doc.font('Helvetica').fontSize(8);
        const h = this.doc.heightOfString(text, { width: widths[i] - 8, lineGap: 1 });
        maxHeight = Math.max(maxHeight, h + 7);
      });
      if (this.y + maxHeight > this.maxY) {
        this.doc.addPage();
        this.y = 40;
        drawHeaderRow();
      }
      if (rowIndex % 2 === 1) {
        this.doc.rect(this.left, this.y, this.contentWidth, maxHeight).fill(COLORS.light);
      }
      cellTexts.forEach((text, i) => {
        const align = columns[i].align || 'left';
        this.doc.fillColor(COLORS.text).font('Helvetica').fontSize(8);
        this.doc.text(text, xs[i] + 4, this.y + 4, {
          width: widths[i] - 8,
          align,
          lineGap: 1,
          lineBreak: true,
        });
      });
      this.doc.moveTo(this.left, this.y + maxHeight).lineTo(this.pageWidth - this.rightMargin, this.y + maxHeight).lineWidth(0.4).strokeColor('#E5E7EB').stroke();
      this.y += maxHeight;
    });

    if (options.totals) {
      this.ensureSpace(22);
      const totalsH = 22;
      this.doc.rect(this.left, this.y, this.contentWidth, totalsH).fill('#E8F1E9');
      columns.forEach((col, i) => {
        const raw = options.totals![col.key];
        if (raw === undefined || raw === null || raw === '') return;
        const text = this.fitText(String(raw), widths[i] - 8, 'Helvetica-Bold', 8.5);
        this.doc.fillColor(COLORS.dark).font('Helvetica-Bold').fontSize(8.5).text(text, xs[i] + 4, this.y + 6, {
          width: widths[i] - 8,
          align: col.align || 'left',
          lineBreak: false,
        });
      });
      this.y += totalsH;
    }
    this.y += 12;
  }

  summaryBox(rows: Array<[string, string]>, options: { highlightLast?: boolean } = {}) {
    const boxW = Math.min(300, this.contentWidth);
    const x = this.pageWidth - this.rightMargin - boxW;
    const rowH = 20;
    const totalH = rows.length * rowH;
    this.ensureSpace(totalH + 10);
    rows.forEach(([label, value], i) => {
      const isLast = i === rows.length - 1;
      const highlighted = isLast && !!options.highlightLast;
      let bg = COLORS.white;
      if (highlighted) bg = COLORS.dark;
      else if (i % 2 === 0) bg = COLORS.light;
      this.doc.rect(x, this.y, boxW, rowH).fill(bg);
      const textColor = isLast && options.highlightLast ? COLORS.white : COLORS.text;
      this.doc.fillColor(textColor).font(isLast ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).text(label, x + 8, this.y + 5, {
        width: boxW * 0.55,
        lineBreak: false,
      });
      this.doc.fillColor(textColor).font('Helvetica-Bold').fontSize(9).text(value, x + boxW * 0.45, this.y + 5, {
        width: boxW * 0.55 - 8,
        align: 'right',
        lineBreak: false,
      });
      this.y = i === rows.length - 1 ? this.y + rowH + 12 : this.y + rowH;
    });
    this.y += 4;
  }

  signatureRow(labels: string[]) {
    const gap = 24;
    const colW = (this.contentWidth - gap * (labels.length - 1)) / labels.length;
    this.ensureSpace(46);
    labels.forEach((label, i) => {
      const x = this.left + i * (colW + gap);
      this.doc.moveTo(x, this.y + 24).lineTo(x + Math.min(150, colW), this.y + 24).lineWidth(0.6).strokeColor(COLORS.muted).stroke();
      this.doc.fillColor(COLORS.muted).font('Helvetica').fontSize(8).text(label, x, this.y + 28, { width: Math.min(150, colW), align: 'center', lineBreak: false });
    });
    this.y += 52;
  }

  spacer(height = 8) {
    this.y += height;
  }

  async toBuffer(): Promise<Buffer> {
    if (this.finished) throw new Error('PDF already finalized');
    this.finished = true;
    const doc = this.doc;
    const range = doc.bufferedPageRange();
    const total = range.count;
    for (let i = 0; i < total; i++) {
      doc.switchToPage(range.start + i);
      const oldBottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc
        .moveTo(this.left, this.pageHeight - 32)
        .lineTo(this.pageWidth - this.rightMargin, this.pageHeight - 32)
        .lineWidth(0.5)
        .strokeColor(COLORS.border)
        .stroke();
      doc
        .fillColor(COLORS.muted)
        .font('Helvetica')
        .fontSize(7.5)
        .text(`Generated by Mandi Management System on ${new Date().toLocaleString('en-IN')}`, this.left, this.pageHeight - 25, {
          lineBreak: false,
        });
      doc.text(`Page ${i + 1} of ${total}`, this.pageWidth - this.rightMargin - 100, this.pageHeight - 25, {
        width: 100,
        align: 'right',
        lineBreak: false,
      });
      doc.page.margins.bottom = oldBottom;
    }

    return new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
      doc.end();
    });
  }
}

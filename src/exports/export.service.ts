import { Injectable } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import { PdfBuilder, PdfBusinessInfo, PdfColumn } from './pdf.builder';

export interface ExportColumn {
  header: string;
  key: string;
  width?: number;
  align?: 'left' | 'center' | 'right';
  /** Optional numeric format for Excel cells: 'money' | 'qty' | 'number' | 'date' | 'text' */
  type?: 'money' | 'qty' | 'number' | 'date' | 'text';
}

export interface ExportTable {
  title: string;
  sheetName?: string;
  columns: ExportColumn[];
  rows: Array<Record<string, any>>;
  totals?: Record<string, any>;
  meta?: Array<[string, string]>;
  notes?: string[];
}

function cellString(value: any, type?: ExportColumn['type']): string {
  if (value === null || value === undefined || value === '') return '';
  if (type === 'date' || value instanceof Date) {
    const d = value instanceof Date ? value : new Date(value);
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
    }
  }
  if (typeof value === 'number') {
    if (type === 'money') return value.toFixed(2);
    if (type === 'qty') return Number(value.toFixed(3)).toString();
    return String(value);
  }
  return String(value);
}

/** Worksheet value of a data cell: blank stays blank, booleans are labelled, numbers stay numeric. */
function dataCellValue(value: any, type?: ExportColumn['type']): string | number {
  let cell: string | number;
  if (value === null || value === undefined || value === '') cell = '';
  else if (typeof value === 'number') cell = value;
  else if (typeof value === 'boolean') cell = value ? 'Yes' : 'No';
  else cell = cellString(value, type);
  return cell;
}

/** Worksheet value of a totals cell: numbers stay numeric so the column format applies. */
function totalsCellValue(value: any): string | number {
  let cell: string | number;
  if (value === undefined || value === null || value === '') cell = '';
  else cell = typeof value === 'number' ? value : String(value);
  return cell;
}

@Injectable()
export class ExportService {
  toCsv(tables: ExportTable[]): Buffer {
    const lines: string[] = [];
    const escape = (value: string) => {
      if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
      return value;
    };
    tables.forEach((table, tIdx) => {
      if (tIdx > 0) lines.push('');
      lines.push(escape(table.title));
      (table.meta || []).forEach(([k, v]) => lines.push(`${escape(k)},${escape(v)}`));
      if (table.meta?.length) lines.push('');
      lines.push(table.columns.map((c) => escape(c.header)).join(','));
      table.rows.forEach((row) => {
        lines.push(table.columns.map((c) => escape(cellString(row[c.key], c.type))).join(','));
      });
      if (table.totals) {
        lines.push(table.columns.map((c) => escape(cellString(table.totals![c.key], c.type))).join(','));
      }
      (table.notes || []).forEach((note) => lines.push(escape(note)));
    });
    return Buffer.from(`\uFEFF${lines.join('\r\n')}`, 'utf8');
  }

  async toExcel(tables: ExportTable[], header?: { business?: PdfBusinessInfo | null; reportTitle?: string }): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = header?.business?.name || 'Mandi Management System';
    workbook.created = new Date();

    const usedNames = new Set<string>();
    tables.forEach((table, index) => {
      const base = (table.sheetName || table.title || `Sheet${index + 1}`).replace(/[\\/*?:[\]]/g, ' ').trim().slice(0, 28) || `Sheet${index + 1}`;
      let name = base;
      let suffix = 2;
      while (usedNames.has(name.toLowerCase())) {
        name = `${base.slice(0, 25)}_${suffix}`;
        suffix += 1;
      }
      usedNames.add(name.toLowerCase());
      const sheet = workbook.addWorksheet(name);
      const colCount = Math.max(1, table.columns.length);

      // Title rows
      const titleRow = sheet.addRow([table.title]);
      titleRow.font = { bold: true, size: 14, color: { argb: 'FF1B4332' } };
      sheet.mergeCells(titleRow.number, 1, titleRow.number, colCount);

      if (header?.business?.name) {
        const sub = sheet.addRow([
          [header.business.name, header.business.merchantName, header.business.mandiName].filter(Boolean).join(' | '),
        ]);
        sub.font = { size: 10, color: { argb: 'FF6B7280' } };
        sheet.mergeCells(sub.number, 1, sub.number, colCount);
      }
      if (table.meta?.length) {
        const metaRow = sheet.addRow([table.meta.map(([k, v]) => `${k}: ${v}`).join('    |    ')]);
        metaRow.font = { size: 9, color: { argb: 'FF374151' } };
        sheet.mergeCells(metaRow.number, 1, metaRow.number, colCount);
      }
      sheet.addRow([]);

      const headerRow = sheet.addRow(table.columns.map((c) => c.header));
      headerRow.eachCell((cell) => {
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1B4332' } };
        cell.alignment = { vertical: 'middle', horizontal: 'left' };
        cell.border = { bottom: { style: 'thin', color: { argb: 'FFE9B949' } } };
      });
      headerRow.height = 20;

      const border = { top: { style: 'thin' as const, color: { argb: 'FFE5E7EB' } }, bottom: { style: 'thin' as const, color: { argb: 'FFE5E7EB' } }, left: { style: 'thin' as const, color: { argb: 'FFE5E7EB' } }, right: { style: 'thin' as const, color: { argb: 'FFE5E7EB' } } };

      table.rows.forEach((row, rowIndex) => {
        const dataRow = sheet.addRow(table.columns.map((c) => dataCellValue(row[c.key], c.type)));
        dataRow.eachCell((cell, colNumber) => {
          const col = table.columns[colNumber - 1];
          cell.border = border;
          cell.font = { size: 9.5 };
          if (rowIndex % 2 === 1) {
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAF7' } };
          }
          if (col?.align) cell.alignment = { horizontal: col.align, vertical: 'middle' };
          if (typeof cell.value === 'number') {
            if (col?.type === 'money') cell.numFmt = '#,##0.00';
            else if (col?.type === 'qty') cell.numFmt = '#,##0.000';
            else if (col?.type === 'number') cell.numFmt = '#,##0';
          }
        });
      });

      if (table.totals) {
        const totalsRow = sheet.addRow(table.columns.map((c) => totalsCellValue(table.totals![c.key])));
        totalsRow.eachCell((cell, colNumber) => {
          const col = table.columns[colNumber - 1];
          cell.font = { bold: true, size: 10, color: { argb: 'FF1B4332' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F1E9' } };
          cell.border = border;
          if (col?.align) cell.alignment = { horizontal: col.align };
          if (typeof cell.value === 'number') {
            if (col?.type === 'money') cell.numFmt = '#,##0.00';
            else if (col?.type === 'qty') cell.numFmt = '#,##0.000';
          }
        });
      }

      (table.notes || []).forEach((note) => {
        const noteRow = sheet.addRow([note]);
        noteRow.font = { italic: true, size: 9, color: { argb: 'FF6B7280' } };
        sheet.mergeCells(noteRow.number, 1, noteRow.number, colCount);
      });

      table.columns.forEach((col, i) => {
        const weight = col.width ?? 1;
        sheet.getColumn(i + 1).width = Math.max(12, Math.min(42, 12 + weight * 10));
      });
      sheet.views = [{ state: 'frozen', ySplit: headerRow.number }];
    });

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer as ArrayBuffer);
  }

  async toPdf(
    tables: ExportTable[],
    header: { title: string; subtitle?: string; business?: PdfBusinessInfo | null; generatedBy?: string; meta?: Array<[string, string]> },
  ): Promise<Buffer> {
    const maxColumns = Math.max(...tables.map((t) => t.columns.length), 0);
    const landscape = maxColumns > 6;
    const meta: Array<[string, string]> = [...(header.meta || [])];
    if (header.generatedBy) meta.push(['Generated By', header.generatedBy]);
    const pdf = new PdfBuilder({
      title: header.title,
      subtitle: header.subtitle,
      business: header.business,
      landscape,
      meta,
    });
    tables.forEach((table, index) => {
      if (index > 0) pdf.spacer(6);
      pdf.sectionTitle(table.title);
      const columns: PdfColumn[] = table.columns.map((c) => ({ header: c.header, key: c.key, width: c.width ?? 1, align: c.align || 'left' }));
      const rows = table.rows.map((row) => {
        const out: Record<string, any> = {};
        table.columns.forEach((c) => {
          out[c.key] = cellString(row[c.key], c.type);
        });
        return out;
      });
      const totals = table.totals
        ? Object.fromEntries(table.columns.map((c) => [c.key, table.totals![c.key] !== undefined ? cellString(table.totals![c.key], c.type) : '']))
        : undefined;
      pdf.table(columns, rows, { totals });
      (table.notes || []).forEach((note) => pdf.paragraph(note, { size: 8, color: '#6B7280' }));
    });
    return pdf.toBuffer();
  }
}

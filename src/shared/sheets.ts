import { z } from 'zod';

export const SHEET_FORMATS = ['csv', 'xlsx'] as const;
export type SheetFormat = (typeof SHEET_FORMATS)[number];

/** Above these sizes a sheet opens read-only (the editor shows the first rows only). */
export const MAX_EDIT_ROWS = 5000;
export const MAX_EDIT_COLS = 200;
export const MAX_SHEET_BYTES = 20 * 1024 * 1024;

/** A connected spreadsheet file. */
export type SheetSummary = {
  id: number;
  name: string;
  path: string;
  format: SheetFormat;
  /** An uploaded copy kept in the app's data folder, rather than a file you connected in place. */
  managed: boolean;
  /** The file is gone from its path. */
  missing: boolean;
  connectedAt: number;
  lastSavedAt: number | null;
};

/** One worksheet as plain text cells, ready to edit. */
export type SheetGrid = {
  id: number;
  name: string;
  format: SheetFormat;
  /** The worksheet shown (always '' for CSV). */
  sheet: string;
  /** Every worksheet in the workbook (empty for CSV). */
  sheets: string[];
  /** File modification stamp. A save must send it back; a different stamp means the file changed on disk. */
  version: string;
  rows: string[][];
  /** Cells the editor must not change, as "row,col" (0-based): formulas and merged cells. */
  locked: string[];
  /** Deleting rows would break formula references, so it's off for sheets with formulas. */
  canDeleteRows: boolean;
  /** Why the sheet can't be saved, if it can't. */
  readOnly: string | null;
};

export const SheetConnect = z.object({
  path: z.string().trim().min(1).max(1000),
  name: z.string().trim().max(120).optional(),
});

export const SheetSave = z.object({
  version: z.string().min(1),
  sheet: z.string().max(200).default(''),
  rows: z
    .array(
      z.object({
        /** The row's index in the grid that was read, or null for a new row (new rows go at the end). */
        src: z.number().int().min(0).nullable(),
        cells: z.array(z.string().max(32_767)).max(MAX_EDIT_COLS),
      }),
    )
    .max(MAX_EDIT_ROWS),
});
export type SheetSave = z.infer<typeof SheetSave>;

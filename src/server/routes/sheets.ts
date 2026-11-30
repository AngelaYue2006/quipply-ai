import type { FastifyPluginAsync } from 'fastify';
import { createReadStream } from 'node:fs';
import { z } from 'zod';
import type { AppContext } from '../app';
import { SheetConnect, SheetSave } from '../../shared/sheets';
import { connectSheet, disconnectSheet, listSheets, readSheet, saveSheet, sheetFile, uploadSheet } from '../../sheets/service';
import { UserError } from '../../profile/resumes';

const Id = z.object({ id: z.coerce.number().int().positive() });
const CONTENT_TYPE = { csv: 'text/csv', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } as const;

/** Spreadsheets on this computer, connected for viewing and editing. Nothing is sent anywhere. */
export const sheetRoutes =
  (ctx: AppContext): FastifyPluginAsync =>
  async (app) => {
    const { db, cfg } = ctx;

    app.get('/sheets', async () => ({ sheets: listSheets(db) }));

    app.post('/sheets/connect', async (req) => connectSheet(db, SheetConnect.parse(req.body)));

    app.post('/sheets/upload', async (req) => {
      const file = await req.file();
      if (!file) throw new UserError('No file uploaded.');
      const bytes = await file.toBuffer();
      if (file.file.truncated) throw new UserError('Spreadsheet must be 10 MB or smaller to upload.');
      return uploadSheet(db, cfg.dataDir, { filename: file.filename, bytes });
    });

    app.get('/sheets/:id', async (req) => {
      const { sheet } = z.object({ sheet: z.string().max(200).optional() }).parse(req.query);
      return readSheet(db, Id.parse(req.params).id, sheet ?? '');
    });

    app.put('/sheets/:id', async (req) => saveSheet(db, cfg.dataDir, Id.parse(req.params).id, SheetSave.parse(req.body)));

    app.delete('/sheets/:id', async (req) => {
      disconnectSheet(db, Id.parse(req.params).id);
      return { ok: true };
    });

    app.get('/sheets/:id/download', async (req, reply) => {
      const f = sheetFile(db, Id.parse(req.params).id);
      return reply
        .type(CONTENT_TYPE[f.format])
        .header('Cache-Control', 'no-store')
        .header('Content-Disposition', `attachment; filename="${f.name.replace(/[^\w.\- ()]/g, '_')}"`)
        .send(createReadStream(f.path));
    });
  };

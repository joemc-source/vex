import type { FastifyInstance } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import type { AppConfig } from '../config.js';
import type { AuditLogRow } from '../db/index.js';
import { makeRequireAuth, requireRole } from '../middleware/auth.js';

export function registerAuditRoutes(app: FastifyInstance, db: DatabaseSync, config: AppConfig) {
  const requireAuth = makeRequireAuth(db, config);

  app.get<{ Querystring: { limit?: string; offset?: string } }>(
    '/api/audit',
    { preHandler: [requireAuth, requireRole(['admin'])] },
    async (request) => {
      const parsedLimit = Number(request.query.limit ?? 100);
      const parsedOffset = Number(request.query.offset ?? 0);
      const limit = Number.isFinite(parsedLimit)
        ? Math.min(Math.max(Math.trunc(parsedLimit), 1), 500)
        : 100;
      const offset = Number.isFinite(parsedOffset) ? Math.max(Math.trunc(parsedOffset), 0) : 0;

      const rows = db
        .prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ? OFFSET ?')
        .all(limit, offset) as unknown as AuditLogRow[];

      const total = (
        db.prepare('SELECT COUNT(*) AS count FROM audit_logs').get() as { count: number }
      ).count;

      return { logs: rows, total };
    }
  );
}

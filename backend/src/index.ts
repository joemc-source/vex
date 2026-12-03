import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import { loadConfig, type AppConfig } from './config.js';
import { initDatabase, type AppDb } from './db/index.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerOidcRoutes } from './routes/oidc.js';
import { registerUserRoutes } from './routes/users.js';
import { registerClusterRoutes } from './routes/clusters.js';
import { registerAuditRoutes } from './routes/audit.js';
import { ConsoleSessionStore, registerConsoleRoutes } from './routes/console.js';
import { registerProxmoxRoutes } from './routes/proxmox.js';
import { startTemperaturePoller } from './services/temperature.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
  "form-action 'self'",
].join('; ');

export interface CreateAppOptions {
  config?: Partial<AppConfig>;
  dbFileName?: string;
}

export async function createApp(options: CreateAppOptions = {}) {
  const config = loadConfig(options.config);
  const db = initDatabase(config, options.dbFileName ?? 'vex.db');
  const consoleStore = new ConsoleSessionStore();

  const fastifyTrustProxy =
    typeof config.trustProxy === 'number'
      ? (_address: string, hop: number) => hop <= (config.trustProxy as number)
      : config.trustProxy;

  const app = Fastify({
    logger: process.env.NODE_ENV !== 'test',
    trustProxy: fastifyTrustProxy,
    bodyLimit: 10 * 1024 * 1024,
  });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    reply.header('Content-Security-Policy', CSP_HEADER);
    if (request.protocol === 'https') {
      reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    return payload;
  });

  await app.register(cookie);
  await app.register(multipart, {
    limits: {
      fileSize: 10 * 1024 * 1024 * 1024, // 10 GB ISO/template upload limit
    },
  });
  await app.register(websocket);

  app.get('/api/health', async () => {
    return {
      status: 'ok',
      service: 'vex',
      timestamp: new Date().toISOString(),
    };
  });

  registerAuthRoutes(app, db.raw, config);
  registerOidcRoutes(app, db.raw, config);
  registerUserRoutes(app, db.raw, config);
  registerClusterRoutes(app, db.raw, config);
  registerAuditRoutes(app, db.raw, config);
  registerConsoleRoutes(app, db.raw, config, consoleStore);
  registerProxmoxRoutes(app, db.raw, config, consoleStore);

  const stopTemperaturePoller =
    process.env.NODE_ENV !== 'test' ? startTemperaturePoller(db.raw, config) : () => {};

  const frontendDist = path.resolve(__dirname, '../../frontend/dist');
  if (fs.existsSync(frontendDist)) {
    await app.register(fastifyStatic, {
      root: frontendDist,
      prefix: '/',
      wildcard: false,
    });

    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api/')) {
        return reply.code(404).send({ error: 'API route not found' });
      }
      return reply.sendFile('index.html');
    });
  }

  app.addHook('onClose', async () => {
    stopTemperaturePoller();
    db.close();
  });

  return { app, db, config };
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const { app, config } = await createApp();

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info(`Received ${signal}, shutting down gracefully...`);
    try {
      await app.close();
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  try {
    await app.listen({ port: config.port, host: config.host });
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

export type { AppDb };

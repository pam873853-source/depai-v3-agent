'use strict';
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const { loadSession, requireAuth, requireRole, csrf, originCheck } = require('./middleware/auth');
const { rateLimit } = require('./middleware/rateLimit');
const { notFound, errorHandler } = require('./middleware/errors');
const system = require('./routes/system');

const PUB = path.join(__dirname, '..', 'public');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Public preview of sandboxed project output (own CSP, token-signed, no cookies needed)
  app.use('/p', require('./routes/preview'));

  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'script-src': ["'self'", 'https://unpkg.com', 'https://cdn.jsdelivr.net'],
        'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com', 'https://cdn.jsdelivr.net'],
        'font-src': ["'self'", 'https://fonts.gstatic.com', 'data:'],
        'img-src': ["'self'", 'data:', 'blob:', 'https:'],
        'connect-src': ["'self'"],
        'frame-src': ["'self'"],
        'frame-ancestors': ["'self'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  }));
  app.use(cookieParser());
  app.use(express.json({ limit: '10mb' }));
  app.use(loadSession);
  app.use('/api', originCheck, csrf, rateLimit({ windowMs: 60000, max: 300, name: 'api' }));

  app.use(require('./services/maintenance').gate);
  app.use('/api/system', system.pub);
  app.use('/api/auth', require('./routes/auth'));
  app.use('/api/agent', requireAuth, require('./routes/agent'));
  app.use('/api/projects', requireAuth, require('./routes/projects'));
  app.use('/api/github', requireAuth, require('./routes/github'));
  app.use('/api/opencode', requireAuth, require('./routes/opencode'));
  app.use('/api/settings', requireAuth, require('./routes/settings'));
  app.use('/api/manage', requireAuth, require('./routes/apiManagement'));
  app.use('/api/admin', requireAuth, requireRole('admin'), require('./routes/admin'));
  app.use('/api/me', requireAuth, system.priv);
  app.use('/api', requireAuth, require('./routes/chat'));
  app.use('/api', notFound);

  // Pages
  const page = (f) => (_req, res) => res.sendFile(path.join(PUB, f));
  app.get('/', page('index.html'));
  app.get(['/login', '/register', '/forgot-password', '/reset-password'], (req, res) => (req.user && ['/login', '/register'].includes(req.path) ? res.redirect('/app') : res.sendFile(path.join(PUB, 'auth.html'))));
  app.get(['/app', '/app/*'], (req, res) => {
    if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
    res.set({ 'Cache-Control': 'no-store, no-cache, must-revalidate', 'CDN-Cache-Control': 'no-store' });
    return res.sendFile(path.join(PUB, 'app.html'));
  });
  app.use(express.static(PUB, {
    index: false,
    setHeaders: (res, file) => {
      if (/\.(svg|png|ico|woff2?)$/.test(file)) res.set('Cache-Control', 'public, max-age=86400');
      else res.set({ 'Cache-Control': 'no-cache, must-revalidate', 'CDN-Cache-Control': 'no-store' });
    },
  }));
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
module.exports = { createApp };

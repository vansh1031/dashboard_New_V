// GET /api/health — for uptime monitors and load balancers.
// Public, cheap, and never exposes secrets: status, uptime, version, DB check.
const express = require('express');
const db = require('../db');
const { version } = require('../package.json');

const router = express.Router();
const startedAt = Date.now();

router.get('/health', (req, res) => {
  let database = 'ok';
  try {
    db.prepare('SELECT 1').get();
  } catch (e) {
    database = 'error';
  }
  const healthy = database === 'ok';
  res.status(healthy ? 200 : 503).json({
    app: 'yash-digital-twin',
    status: healthy ? 'ok' : 'degraded',
    version,
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    database,
    time: new Date().toISOString(),
  });
});

module.exports = router;

// Live per-site data for the regional (country) view.
//
//   GET /api/sites/live   → one summary per site (assets, alerts, OEE + 7-day trend)
//   GET /api/sites/:key   → the same summary plus the site's active alerts and machines
//
// A site is a root row in `plants` with a `site_key` (alpha…sigma, the keys
// the frontend uses). Machines (`nodes`) belong to a site through
// nodes.plant_id (directly or via a bay). Machines without a plant belong
// to the HQ site, which hosts the factory showroom.
//
// Sites without machines report `live: false`; the frontend then shows its
// reference figures and labels them as such.
const express = require('express');
const db = require('../db');

const HQ_SITE_KEY = 'alpha';
const TREND_DAYS = Math.max(1, Number(process.env.RETENTION_DAYS) || 5); // matches the data retention

const q = {
  sites: db.prepare(`
    SELECT id, site_key AS siteKey, name, city, country, lat, lng, status
    FROM plants WHERE site_key IS NOT NULL ORDER BY id
  `),
  plants: db.prepare('SELECT id, parent_id AS parentId FROM plants'),
  nodes: db.prepare('SELECT id, type, name, plant_id AS plantId FROM nodes ORDER BY id'),
  activeAlerts: db.prepare(`
    SELECT a.id, a.node_id AS nodeId, n.name AS nodeName, a.part_key AS partKey, a.severity,
           a.message, a.value, a.threshold, a.acknowledged, a.created_at AS createdAt
    FROM alerts a JOIN nodes n ON n.id = a.node_id
    WHERE a.status = 'active'
    ORDER BY CASE a.severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, a.created_at DESC
  `),
  trend: db.prepare(`
    SELECT date, oee FROM plant_oee_daily WHERE plant_id = ? ORDER BY date DESC LIMIT ${TREND_DAYS}
  `),
  hasDay: db.prepare('SELECT 1 FROM plant_oee_daily WHERE plant_id = ? AND date = ?'),
  insertOeeIfMissing: db.prepare(`
    INSERT OR IGNORE INTO plant_oee_daily (date, plant_id, availability, performance, quality, oee)
    VALUES (@date, @plantId, @availability, @performance, @quality, @oee)
  `),
  upsertOee: db.prepare(`
    INSERT INTO plant_oee_daily (date, plant_id, availability, performance, quality, oee, updated_at)
    VALUES (@date, @plantId, @availability, @performance, @quality, @oee, datetime('now'))
    ON CONFLICT(date, plant_id) DO UPDATE SET
      availability = excluded.availability, performance = excluded.performance,
      quality = excluded.quality, oee = excluded.oee, updated_at = datetime('now')
  `),
};

/** Builds site summaries and returns { sites, nodesBySite, alertsBySite }. */
function collect() {
  const sites = q.sites.all();
  const siteByPlantId = new Map(sites.map((s) => [s.id, s]));
  const hq = sites.find((s) => s.siteKey === HQ_SITE_KEY) || null;

  // Walk up the plant tree (bay → plant) to the owning site.
  const parentOf = new Map(q.plants.all().map((p) => [p.id, p.parentId]));
  function siteForPlant(plantId) {
    let id = plantId;
    for (let depth = 0; id != null && depth < 10; depth += 1) {
      if (siteByPlantId.has(id)) return siteByPlantId.get(id);
      id = parentOf.get(id);
    }
    return null;
  }

  const nodesBySite = new Map(sites.map((s) => [s.siteKey, []]));
  const siteKeyOfNode = new Map();
  for (const node of q.nodes.all()) {
    const site = node.plantId != null ? siteForPlant(node.plantId) : hq;
    if (!site) continue;
    nodesBySite.get(site.siteKey).push(node);
    siteKeyOfNode.set(node.id, site.siteKey);
  }

  const alertsBySite = new Map(sites.map((s) => [s.siteKey, []]));
  for (const alert of q.activeAlerts.all()) {
    const key = siteKeyOfNode.get(alert.nodeId);
    if (key) alertsBySite.get(key).push(alert);
  }
  return { sites, nodesBySite, alertsBySite };
}

/** Worst active alert per machine → running / warning / critical. */
function machineStatuses(nodes, alerts) {
  const worst = new Map();
  for (const a of alerts) {
    if (a.severity === 'critical') worst.set(a.nodeId, 'critical');
    else if (a.severity === 'warning' && worst.get(a.nodeId) !== 'critical') worst.set(a.nodeId, 'warning');
  }
  return nodes.map((n) => ({ id: n.id, name: n.name, type: n.type, status: worst.get(n.id) || 'running' }));
}

function summarise(site, nodes, alerts) {
  const machines = machineStatuses(nodes, alerts);
  const count = (status) => machines.filter((m) => m.status === status).length;
  const bySeverity = (sev) => alerts.filter((a) => a.severity === sev).length;
  const trend = q.trend.all(site.id).reverse();
  const live = nodes.length > 0;
  return {
    siteKey: site.siteKey,
    name: site.name,
    city: site.city,
    country: site.country,
    status: site.status,
    live,
    assets: { total: machines.length, running: count('running'), warning: count('warning'), critical: count('critical') },
    alerts: { total: alerts.length, critical: bySeverity('critical'), warning: bySeverity('warning'), info: bySeverity('info') },
    oee: live && trend.length ? trend[trend.length - 1].oee : null,
    oeeTrend: live ? trend : [],
    machines,
  };
}

/**
 * Recomputes today's OEE for every site that has machines. Same model as
 * the plant-wide OEE tick in server.js, but using only the site's alerts.
 */
function tickSiteOee() {
  const { sites, nodesBySite, alertsBySite } = collect();
  const date = new Date().toISOString().slice(0, 10);
  for (const site of sites) {
    if (!nodesBySite.get(site.siteKey).length) continue;
    const alerts = alertsBySite.get(site.siteKey);
    const critical = alerts.filter((a) => a.severity === 'critical').length;
    const warning = alerts.filter((a) => a.severity === 'warning').length;
    const availability = Math.max(0.55, Math.min(0.99, 0.97 - critical * 0.04 - warning * 0.01));
    const performance = Math.max(0.55, Math.min(0.98, 0.93 - critical * 0.03 - warning * 0.008 + (Math.random() - 0.5) * 0.02));
    const quality = Math.max(0.8, Math.min(0.995, 0.98 - critical * 0.015));
    const oee = Math.round(availability * performance * quality * 10000) / 100;
    q.upsertOee.run({ date, plantId: site.id, availability, performance, quality, oee });
    backfillSiteOee(site.id);
  }
}

/** Fills missing earlier days of a site's OEE trend with simulated values (new sites). */
function backfillSiteOee(plantId) {
  if (q.trend.all(plantId).length >= TREND_DAYS) return;
  for (let back = 1; back < TREND_DAYS; back += 1) {
    const date = new Date(Date.now() - back * 86400000).toISOString().slice(0, 10);
    if (q.hasDay.get(plantId, date)) continue;
    const availability = 0.88 + Math.random() * 0.09;
    const performance = 0.84 + Math.random() * 0.1;
    const quality = 0.95 + Math.random() * 0.04;
    const oee = Math.round(availability * performance * quality * 10000) / 100;
    q.insertOeeIfMissing.run({ date, plantId, availability, performance, quality, oee });
  }
}

const router = express.Router();

router.get('/sites/live', (req, res) => {
  const { sites, nodesBySite, alertsBySite } = collect();
  res.json(sites.map((site) => {
    const { machines, ...summary } = summarise(site, nodesBySite.get(site.siteKey), alertsBySite.get(site.siteKey));
    return summary;
  }));
});

router.get('/sites/:key', (req, res) => {
  const { sites, nodesBySite, alertsBySite } = collect();
  const site = sites.find((s) => s.siteKey === req.params.key);
  if (!site) return res.status(404).json({ error: 'Unknown site' });
  const alerts = alertsBySite.get(site.siteKey);
  res.json({ ...summarise(site, nodesBySite.get(site.siteKey), alerts), activeAlerts: alerts.slice(0, 50) });
});

/** Plant row id of a site (null if the key is unknown). */
function sitePlantId(siteKey) {
  const site = q.sites.all().find((s) => s.siteKey === siteKey);
  return site ? site.id : null;
}

/** Ids of the machines that belong to a site (null if the key is unknown). */
function siteNodeIds(siteKey) {
  const { nodesBySite } = collect();
  if (!nodesBySite.has(siteKey)) return null;
  return new Set(nodesBySite.get(siteKey).map((n) => n.id));
}

module.exports = { router, tickSiteOee, sitePlantId, siteNodeIds, collect, summarise };

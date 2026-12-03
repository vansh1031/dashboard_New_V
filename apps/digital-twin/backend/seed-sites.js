// Gives every site (plant) on the globe its own factory floor: a set of
// machines laid out in its 3D scene, linked by material-flow arrows, with
// sensors mapped so the built-in simulator produces live data for them.
//
// Runs on every start but seeds each site only once (settings flag
// `seeded_site_<key>`), so machines an admin later moves or deletes are
// never put back. The HQ site (alpha) already has the showroom layout.
//
// Machine names start with the site's code (e.g. "DXB CNC-01") so they
// are unique across plants; the assistant and alerts rely on that.

// Site key -> short code used in machine names
const SITE_CODES = {
  alpha: 'IDR', beta: 'PNQ', gamma: 'HYD', delta: 'BLR',
  omega: 'STR', sigma: 'DTW',
  zeta: 'DXB', eta: 'AUH', theta: 'SHJ',
};

const TYPE_LABEL = { cnc: 'CNC', arm: 'Robotic Arm', indmill: 'Ind Mill', mill: 'Mill' };

// Floor layouts: [type, x, z, scale, rY]; links are [fromIndex, toIndex, label]
const LAYOUTS = {
  // CNC machining line
  machining: {
    machines: [['indmill', -4, -1.5, 1, 0.3], ['cnc', -0.5, -2.5, 1.2, 0], ['arm', 2.5, -0.5, 1, -0.5], ['cnc', 0, 2.5, 1.2, 3.14]],
    links: [[0, 1, 'Rough to Finish'], [1, 2, 'Material Output'], [2, 3, 'Load Part']],
  },
  // Robot assembly cell
  assembly: {
    machines: [['mill', -4, 0, 1, 0], ['arm', -1.2, -2, 1, 0.4], ['cnc', 1.8, -2.2, 1.2, 0], ['arm', 1.5, 1.8, 1, -2.6], ['arm', -1.5, 2.2, 1, 2.4]],
    links: [[0, 1, 'Blank Feed'], [1, 2, 'Load CNC'], [2, 3, 'Unload'], [3, 4, 'Assembly Handover']],
  },
  // Heavy milling bay
  milling: {
    machines: [['indmill', -4, -1, 1, 0.2], ['mill', -1.2, -2.5, 1, 0], ['mill', -1.2, 1.8, 1, 3.14], ['cnc', 1.8, -0.2, 1.2, -1.57], ['arm', 3.4, 2.2, 1, -0.8]],
    links: [[0, 1, 'Rough Cut'], [0, 2, 'Rough Cut'], [1, 3, 'Finish'], [2, 3, 'Finish'], [3, 4, 'Pick & Place']],
  },
};

const SITE_LAYOUTS = {
  beta: 'assembly',
  gamma: 'milling',
  delta: 'machining',
  omega: 'milling',
  sigma: 'assembly',
  zeta: 'machining',
  eta: 'milling',
  theta: 'assembly',
};

function seedSiteMachines(db) {
  // Whole-machine sensor for the corded milling machine (no part model)
  db.prepare(`
    INSERT OR IGNORE INTO sensor_config (asset_type, sensor_name, unit, green_max, yellow_max, sim_min, sim_max)
    VALUES ('mill', 'Spindle Vibration', 'mm/s', 7.1, 11.2, 0.5, 14)
  `).run();

  const getFlag = db.prepare('SELECT 1 FROM settings WHERE key = ?');
  const setFlag = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
  const getSite = db.prepare('SELECT id FROM plants WHERE site_key = ?');
  const insertNode = db.prepare('INSERT INTO nodes (type, name, x, z, scale, rY, plant_id) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const insertRel = db.prepare('INSERT INTO relationships (from_id, to_id, label) VALUES (?, ?, ?)');
  const partsOf = db.prepare('SELECT part_key FROM parts WHERE asset_type = ? ORDER BY rowid');
  const catalogOf = db.prepare('SELECT id FROM sensor_catalog WHERE asset_type = ? ORDER BY id');
  const insertMap = db.prepare("INSERT OR IGNORE INTO part_sensor_map (node_id, part_key, sensor_id, updated_at) VALUES (?, ?, ?, datetime('now'))");

  // Older databases named three sites differently from the screens
  // ("Indore Smart Plant" vs "Alpha IoT Hub"); use the names the UI shows.
  const DISPLAY_NAMES = { alpha: 'Alpha IoT Hub', omega: 'Omega Automated Facility', sigma: 'Sigma Robotics Hub' };
  const rename = db.prepare('UPDATE plants SET name = ? WHERE site_key = ? AND name != ?');
  for (const [key, name] of Object.entries(DISPLAY_NAMES)) rename.run(name, key, name);

  // The HQ showroom machines were created with no sensors matched, so they
  // showed no live data. Match them once, like every other plant.
  if (!getFlag.get('mapped_hq_sensors')) {
    const unmapped = db.prepare(`
      SELECT n.id, n.type FROM nodes n
      WHERE n.type IN ('cnc', 'arm', 'indmill')
        AND NOT EXISTS (SELECT 1 FROM part_sensor_map m WHERE m.node_id = n.id AND m.sensor_id IS NOT NULL)
    `).all();
    const setMap = db.prepare("INSERT OR REPLACE INTO part_sensor_map (node_id, part_key, sensor_id, updated_at) VALUES (?, ?, ?, datetime('now'))");
    for (const n of unmapped) {
      const parts = partsOf.all(n.type);
      const catalog = catalogOf.all(n.type);
      if (parts.length && catalog.length) parts.forEach((p, i) => setMap.run(n.id, p.part_key, catalog[i % catalog.length].id));
    }
    setFlag.run('mapped_hq_sensors', new Date().toISOString());
  }

  for (const [siteKey, layoutName] of Object.entries(SITE_LAYOUTS)) {
    const flag = `seeded_site_${siteKey}`;
    if (getFlag.get(flag)) continue;
    const site = getSite.get(siteKey);
    if (!site) continue;
    const layout = LAYOUTS[layoutName];
    const code = SITE_CODES[siteKey];
    const counters = {};
    db.exec('BEGIN');
    try {
      const ids = layout.machines.map(([type, x, z, scale, rY]) => {
        counters[type] = (counters[type] || 0) + 1;
        const name = `${code} ${TYPE_LABEL[type]}-${String(counters[type]).padStart(2, '0')}`;
        const id = Number(insertNode.run(type, name, x, z, scale, rY, site.id).lastInsertRowid);
        // Map each part to a catalog sensor (same rule as the HQ showroom)
        const parts = partsOf.all(type);
        const catalog = catalogOf.all(type);
        if (parts.length && catalog.length) {
          parts.forEach((p, i) => insertMap.run(id, p.part_key, catalog[i % catalog.length].id));
        }
        return id;
      });
      for (const [from, to, label] of layout.links) insertRel.run(ids[from], ids[to], label);
      setFlag.run(flag, new Date().toISOString());
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      console.warn(`Seeding machines for site ${siteKey} failed:`, e.message);
    }
  }
}

module.exports = { seedSiteMachines, SITE_CODES };

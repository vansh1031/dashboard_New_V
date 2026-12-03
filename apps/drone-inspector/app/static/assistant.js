// Flight Assistant for the Drone Inspector.
// Rule-based (no AI model, works offline): the question is matched to an intent with the shared
// typo-tolerant matcher (EdgeAIAssistant.nlu) and answered from the live drone state, the
// captures and the mission plan. Buttons in answers run safe actions only (land, hover, return
// home, capture, open a tab, load the demo mission). It never takes off or starts a mission by
// itself: those always go through the pre-flight checklist and a person's click.
(function () {
  'use strict';
  const A = window.EdgeAIAssistant, DI = window.DI;
  if (!A || !DI) return;
  const nlu = A.nlu;

  const INTENTS = [
    { id: 'greet', phrases: ['hi', 'hello', 'hey', 'good morning', 'good evening', 'thanks', 'thank you', 'namaste'] },
    { id: 'help', phrases: ['help', 'what can you do', 'what can i ask', 'options', 'commands'] },
    { id: 'status', phrases: ['status', 'how is the drone', 'drone status', 'where is the drone', 'position', 'flying', 'is it flying', 'connected', 'height', 'altitude', 'heading', 'temperature', 'telemetry', 'situation'] },
    { id: 'battery', weight: 2, phrases: ['battery', 'charge', 'how much battery', 'power left', 'how long can it fly', 'flight time left', 'enough battery'] },
    { id: 'findings', weight: 2, phrases: ['findings', 'issues', 'problems', 'defects', 'what did you find', 'what did it find', 'what was found', 'last inspection', 'latest inspection', 'inspection find', 'anything found', 'results', 'inspection results', 'critical', 'warnings', 'faults', 'which machines', 'worst machine', 'rust', 'leak', 'overheating', 'what is wrong'] },
    { id: 'mission', weight: 2, phrases: ['mission', 'mission progress', 'how far', 'waypoints', 'plan', 'flight plan', 'route', 'how long will the mission take', 'mission time', 'estimate'] },
    { id: 'connect', weight: 2, phrases: ['how to connect', 'connect tello', 'connect the drone', 'wifi', 'wi fi', 'pair', 'setup tello', 'use the real drone', 'real drone', 'tello'] },
    { id: 'trouble', weight: 2, phrases: ['not connecting', 'cannot connect', 'cant connect', 'no video', 'black video', 'video not working', 'colours wrong', 'colors wrong', 'blue', 'drifting', 'drift', 'unstable', 'landed by itself', 'problem with drone', 'troubleshoot', 'error'] },
    { id: 'safety', weight: 2, phrases: ['safety', 'is it safe', 'geofence', 'limits', 'failsafe', 'fail safe', 'max height', 'maximum altitude', 'emergency', 'person detection', 'people'] },
    { id: 'coords', weight: 2, phrases: ['coordinates', 'x y z', 'what is yaw', 'yaw', 'how do coordinates work', 'origin', 'take off point', 'centimetres', 'units'] },
    { id: 'tech', weight: 2, phrases: ['how does it work', 'which algorithm', 'what algorithm', 'algorithms', 'which model', 'what model', 'technology', 'tech stack', 'are you an ai', 'how does the ai work', 'classifier', 'opencv', 'clip', 'vlm', 'mediapipe'] },
    { id: 'keys', weight: 2, phrases: ['keyboard', 'shortcuts', 'keys', 'how to fly', 'manual control', 'joystick', 'controls'] },
    { id: 'report', weight: 2, phrases: ['report', 'reports', 'pdf', 'print', 'export'] },
    { id: 'do_land', weight: 3, phrases: ['land', 'land now', 'land the drone', 'come down'] },
    { id: 'do_hover', weight: 3, phrases: ['hover', 'stop', 'hold position', 'pause', 'wait'] },
    { id: 'do_home', weight: 3, phrases: ['return home', 'go home', 'come back', 'rth', 'return to home'] },
    { id: 'do_capture', weight: 3, phrases: ['capture', 'take a photo', 'take photo', 'take picture', 'snapshot', 'inspect now'] },
    { id: 'do_takeoff', weight: 3, phrases: ['take off', 'takeoff', 'launch', 'fly now', 'start flying'] },
    { id: 'do_demo', weight: 3, phrases: ['demo', 'start demo', 'demo mission', 'run the demo', 'start mission', 'start the mission', 'run mission'] },
    { id: 'sim', weight: 2, phrases: ['simulator', 'simulation', 'switch to simulator', 'virtual drone', 'no drone'] },
  ];
  const OFF_TOPIC = /\b(weather|joke|movie|song|news|cricket|football|recipe|stock|bitcoin|capital of|president|poem)\b/;
  const CHIPS = ['Drone status', 'What did you find?', 'How do I connect the Tello?', 'Is there enough battery?', 'Which AI models are used?', 'Start the demo mission'];

  const S = () => DI.S;
  const tel = () => S().status.telemetry || {};
  const lim = () => S().status.limits || {};
  const caps = () => [...S().captures.values()];
  const mm = (s) => { s = Math.round(s); return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`; };

  function needLink() {
    if (!S().status.server) return { text: 'The drone app is not answering right now. Wait a moment and ask again.' };
    if (!S().status.connected) return { text: `The drone is **not connected** (mode: **${S().status.mode === 'tello' ? 'DJI Tello' : 'Simulator'}**). Press **Connect** on the Fly tab.`, actions: [{ label: 'Connect now', action: 'connect' }] };
    return null;
  }

  const ANSWERS = {
    greet: () => ({ text: 'Hello! I am the Flight Assistant. Ask me about the drone, the inspection findings, the mission plan or how to connect the DJI Tello.' }),
    help: () => ({ text: 'Try:\n• **Drone status**, **battery**, **where is the drone**\n• **What did you find?**, **which machine is worst?**\n• **Mission progress**, **how long will the mission take?**\n• **How do I connect the Tello?**, **no video**\n• **Land**, **hover**, **return home**, **take a photo**\n• **Which AI models are used?**' }),
    status() {
      const n = needLink(); if (n) return n;
      const s = S().status, t = tel(), p = s.pose || {};
      return {
        text: `[[${s.flying ? 'ok' : 'warn'}:${s.flying ? 'FLYING' : 'ON THE GROUND'}]] · ${s.mode === 'tello' ? 'DJI Tello' : 'Simulator'}`,
        table: { head: ['Reading', 'Value'], rows: [
          ['Battery', `${t.battery ?? '?'} %`], ['Height', `${t.height ?? Math.round(p.z || 0)} cm`],
          ['Position (x, y)', `${Math.round(p.x || 0)}, ${Math.round(p.y || 0)} cm from take-off`], ['Heading', `${Math.round(p.yaw || 0)}°`],
          ['Temperature', `${t.temperature ?? '?'} °C`], ['Video', `${(s.video || {}).fps ?? 0} fps`],
        ] },
      };
    },
    battery() {
      const n = needLink(); if (n) return n;
      const b = tel().battery, l = lim();
      const mins = b != null ? Math.max(0, (b - l.land_battery) / 7.7) : null;
      const m = DI.getMission(), e = DI.estimate(m);
      const enough = b != null && b - e.battery >= l.land_battery;
      return { text: `Battery **${b}%**. Roughly **${mins != null ? mins.toFixed(1) : '?'} min** of flight before the automatic landing at ${l.land_battery}%.\n`
        + (m.waypoints.length ? `The planned mission “${m.name}” needs about **${e.battery}%** (${mm(e.time)}): ${enough ? '[[ok:enough battery]]' : '[[crit:not enough battery, charge or swap it first]]'}.` : '')
        + (b < l.min_battery ? `\nMissions need at least ${l.min_battery}% to start.` : ''),
        actions: S().status.mode === 'simulator' && !S().status.flying ? [{ label: 'Fresh simulator battery', action: 'recharge' }] : [] };
    },
    findings(q) {
      const list = caps().filter((c) => c.result);
      if (!list.length) return { text: 'No inspection photos yet. Run a mission or press **Capture & inspect** while the camera faces a machine.', actions: [{ label: 'Load the demo mission', action: 'demo' }] };
      const rank = { critical: 0, warning: 1, ok: 2 };
      const byAsset = new Map();
      list.sort((a, b) => (a.id < b.id ? 1 : -1)).forEach((c) => { if (!byAsset.has(c.waypoint)) byAsset.set(c.waypoint, c); });
      let rows = [...byAsset.values()].sort((a, b) => rank[a.result.severity] - rank[b.result.severity]);
      const kind = ['rust', 'leak', 'overheat'].find((k) => nlu.hasPhrase(q, k) || (k === 'overheat' && nlu.hasPhrase(q, 'overheating')));
      if (kind) rows = rows.filter((c) => c.result.label === kind);
      const crit = rows.filter((c) => c.result.severity === 'critical').length, warn = rows.filter((c) => c.result.severity === 'warning').length;
      if (!rows.length) return { text: `No machine shows ${kind === 'overheat' ? 'overheating' : kind} in the latest photos.` };
      return {
        text: `Latest result for **${rows.length}** machine${rows.length > 1 ? 's' : ''}: ${crit ? `[[crit:${crit} critical]] ` : ''}${warn ? `[[warn:${warn} warning]] ` : ''}${!crit && !warn ? '[[ok:no issues]]' : ''}\n`
          + (rows[0].result.severity !== 'ok' ? `Most urgent: **${rows[0].waypoint}**: ${rows[0].result.action}` : ''),
        table: { head: ['Machine', 'Finding', 'Conf.'], rows: rows.slice(0, 8).map((c) => [`${c.waypoint}`, `[[${c.result.severity === 'ok' ? 'ok' : c.result.severity === 'warning' ? 'warn' : 'crit'}:${c.result.title}]]`, `${Math.round(c.result.confidence * 100)}%`]) },
        actions: [{ label: 'Open Findings', action: 'tab:findings' }, { label: 'Open Reports', action: 'tab:reports' }],
      };
    },
    mission() {
      const ms = S().mission || {};
      if (['running', 'paused', 'aborting'].includes(ms.state)) {
        const p = ms.progress || {};
        return { text: `Mission **${ms.name}** is **${ms.state}**: ${p.step || ''} (waypoint ${Math.min(p.index + 1, p.total)} of ${p.total}).`,
          actions: [ms.state === 'paused' ? { label: 'Resume', action: 'resume' } : { label: 'Pause (hover)', action: 'hover' }, { label: 'Abort & land', action: 'abort' }] };
      }
      const m = DI.getMission(), e = DI.estimate(m);
      if (!m.waypoints.length) return { text: 'No waypoints planned. In the **Plan** tab, click the map next to each machine; I point the camera at the nearest machine automatically.', actions: [{ label: 'Open Plan', action: 'tab:plan' }, { label: 'Load the demo mission', action: 'demo' }] };
      return { text: `Planned: **${m.name}**, ${m.waypoints.length} waypoints, ${(e.dist / 100).toFixed(1)} m at ${m.speed} cm/s. About **${mm(e.time)}** and **${e.battery}%** battery${m.return_home ? ', then back to the take-off point' : ''}.`
          + (ms.state && ms.state !== 'idle' ? `\nLast mission: ${ms.state}.` : ''),
        table: { head: ['#', 'Machine', 'x, y, z (cm)', 'Camera'], rows: m.waypoints.map((w, i) => [i + 1, w.name, `${w.x}, ${w.y}, ${w.z}`, `${w.yaw}°`]) },
        actions: [{ label: 'Open Plan', action: 'tab:plan' }, { label: 'Start (with checklist)', action: 'start' }] };
    },
    connect: () => ({ text: 'To fly the **DJI Tello**:\n1. Put it on a flat open spot (2 m clear), camera towards the first machine, and switch it on.\n2. On the Jetson, join the Wi-Fi **TELLO-xxxxxx** (no password). No internet is needed.\n3. Setup tab → **DJI Tello**, then **Connect** on the Fly tab.\n4. **Take off** runs the pre-flight checklist first.',
      actions: [{ label: 'Open Setup', action: 'tab:setup' }] }),
    trouble: (q) => {
      if (nlu.hasPhrase(q, 'video') || nlu.hasPhrase(q, 'black')) return { text: 'No video usually means UDP port **11111** is blocked. Run `sudo ufw allow 11111/udp` (and 8890/udp for telemetry). Video also needs the drone connected: the picture says “Drone not connected” until then.' };
      if (nlu.hasPhrase(q, 'blue') || nlu.hasPhrase(q, 'colours wrong') || nlu.hasPhrase(q, 'colors wrong')) return { text: 'Swapped colours come from an older djitellopy that sends BGR. Set **TELLO_FRAME_RGB=false** in `.env` and restart the app.' };
      if (nlu.hasPhrase(q, 'drift') || nlu.hasPhrase(q, 'drifting') || nlu.hasPhrase(q, 'unstable')) return { text: 'The Tello holds position with its downward camera. Give it **light** and a **textured floor** (a mat or tape lines). Glossy or plain floors cause drift; positions on the map are estimates (dead-reckoning).' };
      if (nlu.hasPhrase(q, 'landed by itself')) return { text: `It lands by itself when the battery reaches **${lim().land_battery}%** (failsafe), or if it hears nothing for 15 s (the app sends keep-alives while flying).` };
      return { text: '“Cannot reach Tello” means the Jetson is not on the **TELLO-xxxxxx** Wi-Fi, or the drone switched itself off after some idle minutes. Switch it on again, rejoin the Wi-Fi, then press Connect.', actions: [{ label: 'Open Setup', action: 'tab:setup' }] };
    },
    safety() {
      const l = lim(), pp = S().status.people || {};
      return { text: 'Safety built in:\n• **Geofence**: moves and waypoints must stay within ±' + (l.geofence_cm / 100) + ' m of the take-off point.\n• **Height** limited to ' + l.min_alt + '–' + l.max_alt + ' cm.\n• **Battery**: missions need ' + l.min_battery + '%; automatic landing at ' + l.land_battery + '% (also in manual flight); a mission returns home when the battery gets low.\n• **Pre-flight checklist** before every take-off and mission.\n• **Hover** pauses a mission; **Land** aborts it.\n• **Emergency stop** (tap twice) cuts the motors.\n• **Person warning**: ' + (pp.available ? 'MediaPipe person detection on the drone video.' : 'not available on this machine.') };
    },
    coords: () => ({ text: 'Positions are in **centimetres from the take-off point**: **x** forward (the way the drone faces at take-off), **y** to the left, **z** height. **Yaw** is where the camera points, in degrees clockwise from the take-off direction (90° = right, 270° = left). The Tello has no GPS, so the position is worked out from the commands sent (dead-reckoning).' }),
    tech: () => ({
      text: 'How it works (all on the Jetson, offline):',
      table: { head: ['Part', 'Technology'], rows: [
        ['Drone link', 'DJI Tello SDK over Wi-Fi UDP · djitellopy'],
        ['Video', 'H.264 from the drone → OpenCV → MJPEG to the browser'],
        ['Inspection AI', `${(S().status.classifiers || ['heuristic']).join(' → ')}: OpenCV HSV colour analysis by default; optional CLIP (zero-shot) or a vision-language model via Ollama when installed`],
        ['Person warning', 'MediaPipe Object Detector · EfficientDet-Lite0 (COCO person class)'],
        ['Flight path', 'Waypoint missions · Tello “go x y z speed” · dead-reckoned pose'],
        ['Server', 'Python FastAPI · WebSocket telemetry'],
        ['This assistant', 'Rule-based language matching · works offline'],
      ] },
    }),
    keys: () => ({ text: 'Fly tab keys: **W A S D** move, **R / F** up and down, **Q / E** turn, **Space** take a photo, **H** hover, **L** land. The step size (20–200 cm) and turn size (15–90°) are below the pad.' }),
    report: () => ({ text: 'Every mission writes a report: route map, findings table with recommended actions, and all photos. Open it from **Reports** and use **Print / save as PDF**.', actions: [{ label: 'Open Reports', action: 'tab:reports' }] }),
    do_land() { const n = needLink(); if (n) return n; if (!S().status.flying) return { text: 'The drone is already on the ground.' }; return { text: 'Landing the drone now.', run: 'land' }; },
    do_hover() { const n = needLink(); if (n) return n; if (!S().status.flying) return { text: 'The drone is on the ground, so there is nothing to hold.' }; return { text: 'Holding position (a running mission pauses).', run: 'hover' }; },
    do_home() { const n = needLink(); if (n) return n; if (!S().status.flying) return { text: 'The drone is on the ground.' }; return { text: 'Flying back to the take-off point.', run: 'home' }; },
    do_capture() { const n = needLink(); if (n) return n; return { text: 'Taking a photo; the result appears in Findings in a moment.', run: 'capture' }; },
    do_takeoff() { const n = needLink(); if (n) return n; if (S().status.flying) return { text: 'The drone is already flying.' }; return { text: 'Take-off always goes through the pre-flight checklist. Press the button when the area is clear.', actions: [{ label: 'Pre-flight checklist', action: 'takeoff' }] }; },
    do_demo: () => ({ text: 'The demo mission visits four machines (pump, motor, panel, compressor), photographs each and returns home. I load it; you start it after the checklist.', actions: [{ label: 'Load the demo mission', action: 'demo' }, { label: 'Start (with checklist)', action: 'start' }] }),
    sim: () => ({ text: `Current mode: **${S().status.mode === 'tello' ? 'DJI Tello' : 'Simulator'}**. The simulator is a virtual drone in a factory with four machines, for demos without hardware. Switch in the Setup tab while on the ground.`, actions: [{ label: 'Open Setup', action: 'tab:setup' }] }),
  };

  function answer(q) {
    if (OFF_TOPIC.test(nlu.normalize(q))) return { text: 'I can only help with the drone, its missions and the inspection findings.' };
    const hit = nlu.matchIntent(q, INTENTS);
    if (!hit) return { text: 'Sorry, I didn\'t get that. Try one of the suggestions below.', chips: CHIPS };
    const r = ANSWERS[hit.id](q);
    if (r.run) { const a = r.run; delete r.run; act(a); }
    return r;
  }

  async function act(a) {
    if (a.startsWith('tab:')) return DI.setTab(a.slice(4));
    switch (a) {
      case 'connect': try { await DI.post('/api/connect'); DI.toast('Connected'); } catch (e) { DI.toast(e.message, true); } break;
      case 'land': case 'hover': case 'home': case 'recharge': DI.command(a); break;
      case 'capture': DI.capture(); break;
      case 'takeoff': if (await DI.preflight('Pre-flight checklist', 'Take off')) DI.command('takeoff'); break;
      case 'demo': try { await DI.loadMission('demo_factory_floor'); DI.setTab('plan'); DI.toast('Demo mission loaded'); } catch (e) { DI.toast(e.message, true); } break;
      case 'start': DI.startMission(); break;
      case 'resume': DI.post('/api/mission/resume'); break;
      case 'abort': DI.post('/api/mission/abort'); break;
      default: break;
    }
  }

  A.mount({
    name: 'Flight Assistant', short: 'Flight AI',
    subtitle: 'Drone status, findings, missions and setup help',
    greeting: 'Hi, I am the Flight Assistant. I can report the drone status and the inspection findings, explain the mission, help connect the DJI Tello, and land, hover or take a photo on request.',
    suggestions: () => CHIPS,
    answer, onAction: act,
  });

  window.EdgeAITech.register([
    { selector: '#fpv', place: 'float', text: 'DJI Tello SDK (djitellopy) · H.264 → OpenCV → MJPEG · MediaPipe EfficientDet-Lite0 person warning', dark: true, style: { left: '12px', bottom: '56px', zIndex: '3' } },
    { selector: '#instruments', place: 'inside', text: 'Tello state stream (UDP 8890) → FastAPI WebSocket, 1 Hz' },
    { selector: '.mini', place: 'inside', text: 'Dead-reckoned pose from flight commands · HTML Canvas' },
    { selector: '.plan-map', place: 'inside', text: 'Waypoint planner · Tello “go x y z speed” · geofence check' },
    { selector: '#m-est', place: 'after', text: 'Flight-time model: distance ÷ speed + turns + settle; Tello ≈ 7.7 % battery per minute' },
    { selector: '#f-sum', place: 'after', text: 'Inspection AI: OpenCV HSV colour analysis (rust · leak · hot-spot) · optional CLIP / VLM (Ollama)' },
    { selector: '#rep-table', place: 'after', text: 'Reports: JSON per mission + capture store · printable HTML' },
  ]);
  // Header, right side: just before the theme button.
  window.EdgeAITech.mountToggle(document.getElementById('themeBtn'), 'beforebegin', { className: 'hdr-techtoggle' });
})();

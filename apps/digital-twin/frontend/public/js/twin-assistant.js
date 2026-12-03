// Digital Twin glue for the shared assistant panel (vendor/edgeai/edgeai-assistant.js):
//  * sends each question with what is on screen to POST /api/assistant
//  * turns answer buttons into navigation (globe → country → plant → machine)
//  * registers the technology labels shown when presenting ("pitch mode")
(function () {
  'use strict';
  if (!window.EdgeAIAssistant) return;

  const nav = () => window.TwinNav;
  const ctx = () => (nav() ? nav().state() : {});

  function go(action) {
    const n = nav();
    if (!n || !action) return;
    switch (action.type) {
      case 'globe': n.goGlobal(); break;
      case 'country': n.openCountry(action.key); break;
      case 'site': n.openSite(action.key); break;
      case 'enter': n.enterSite(action.key); break;
      case 'machine': n.focusMachine(action.site, action.nodeId); break;
      case 'config': {
        if (!n.configState().inPlant) { n.enterSite(n.configState().site); }
        const open = () => { if (!n.openConfig(action.tab)) { n.selectFirstMachine(); setTimeout(() => n.openConfig(action.tab), 300); } };
        setTimeout(open, n.configState().inPlant ? 0 : 1500);
        break;
      }
      case 'signin': n.signIn(); break;
      default: break;
    }
  }

  function suggestions() {
    const c = ctx();
    if (c.level === 'plant') return ["What's wrong here?", 'How is this plant doing?', 'Which machine here is most at risk?', 'How do I configure a machine?', 'How do I set the limits?', 'How does this 3D view work?'];
    if (c.level === 'region') return ['How is this country doing?', 'Which plant is best?', 'Any critical alerts?', 'Compare Dubai and Indore'];
    return ['How is the UAE doing?', 'Which machine is most at risk?', 'Compare Dubai and Indore', 'Any critical alerts?', 'Which plant uses the most energy?', 'What can you do?'];
  }

  // ---- Configuration help, answered on the device (no server round-trip) ----
  const CFG_RE = /\b(config|configur\w*|set ?up|setup|map(ping)?|assign|link|threshold\w*|limit\w*|add (a )?sensor|new sensor|delete (a )?sensor|unassigned|edit sensor|sensor catalog|green|yellow|red zone)\b/;
  function configHelp(q) {
    const t = q.toLowerCase();
    if (!CFG_RE.test(t)) return null;
    if (/\b(alert|alarm)s?\b/.test(t) && !/threshold|limit/.test(t)) return null; // "any red alerts?" is a data question
    const st = nav() ? nav().configState() : {};
    const who = st.machine ? `**${st.machine}** is selected` : 'No machine is selected yet — click one in the 3D view first';
    const lock = st.admin ? '' : (st.signedIn
      ? '\n\nYou are signed in as a normal user, so you can look but not change. An **admin** account can edit.'
      : '\n\nChanging the setup needs an **admin** sign-in (you can still look without one).');
    const actions = [
      { label: 'Open the Sensors tab', action: { type: 'config', tab: 'thresholds' } },
      { label: 'Open the Parts tab', action: { type: 'config', tab: 'sensors' } },
    ];
    if (!st.admin) actions.push({ label: 'Sign in', action: { type: 'signin' } });
    let text;
    if (/threshold|limit|green|yellow|red/.test(t)) {
      text = 'Each sensor has two limits:\n• **Normal up to** — below this the part shows **green**\n• **Warning up to** — between the two it is **yellow**; above it is **critical (red)** and raises an alert\n\nOpen the **Sensors** tab, press ✎ on a sensor, and type the two numbers. The coloured bar under the fields shows the result as you type.';
    } else if (/add|new|delete|edit|catalog/.test(t)) {
      text = 'Sensors are kept in a list per machine type (the **sensor catalog**).\n• **Add**: open the **Sensors** tab → **+ Add sensor** → name, unit, two limits → Save\n• **Edit**: press ✎ next to the sensor\n• **Delete**: press ×; any part that used it becomes unassigned';
    } else if (/map|assign|link|unassigned|part/.test(t)) {
      text = 'To connect a sensor to a part:\n1. Click the machine in the 3D view\n2. Open the **Parts** tab\n3. For each part, pick its sensor from the drop-down — it saves at once\n\nClick a part name to light it up in 3D. Parts showing **Unassigned** have no sensor yet, so they stay grey.';
    } else {
      text = 'Setting up a machine takes three steps:\n1. **Sensors** tab — what is measured, its unit, and when it turns yellow / red\n2. **Parts** tab — tell the twin which sensor measures which part\n3. **Live** — parts are tinted green / yellow / red from the readings';
    }
    return { text: text + '\n\n' + who + '.' + lock, actions, tag: 'Setup help' };
  }

  const assistant = window.EdgeAIAssistant.mount({
    name: 'Twin Assistant',
    short: 'the Twin',
    subtitle: 'Answers from the digital twin’s live data',
    engine: 'Rule-based language matching · works offline',
    greeting: 'Hi! I know every plant, machine, sensor and alert in this twin. Ask me anything about them, or tap a suggestion.',
    suggestions,
    async answer(q) {
      const local = configHelp(q);
      if (local) return local;
      const res = await fetch('/api/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q, ctx: ctx() }),
      });
      const reply = await res.json();
      if (reply.navigate) setTimeout(() => go(reply.navigate), 400); // "take me to …"
      return reply;
    },
    onAction: go,
  });
  window.TwinAssistant = assistant;

  // ---- technology labels (toggle with the "Tech labels" button)
  window.EdgeAITech.register([
    { selector: '#globeStage', place: 'float', text: '3D globe: globe.gl on Three.js / WebGL · NASA Blue Marble texture', light: true, style: { left: '16px', top: '16px' } },
    { selector: '#globeQuickBar', place: 'float', text: 'Live plant status from Node.js API', light: true, style: { right: '-6px', top: '-6px' } },
    { selector: '.rgn-map__box', place: 'float', text: 'Map: Natural Earth (India official boundary) · SVG Mercator projection', style: { left: '12px', bottom: '84px' } },
    { selector: '.rgn-chart', place: 'before', text: 'Chart.js · 5-day OEE from SQLite (A × P × Q)' },
    { selector: '.rgn-strip', place: 'float', text: 'KPIs refresh every 10 s from the Express REST API', style: { right: '12px', top: '-12px' } },
    { selector: '#viewport-wrap', place: 'float', text: '3D: Three.js r128 · glTF + Draco models · parts tinted by live sensor values', style: { left: '50%', top: '10px', transform: 'translateX(-50%)' } },
    { selector: '#dashTop', place: 'float', text: 'OEE = Availability × Performance × Quality · recomputed every minute', style: { right: '8px', top: '-10px' } },
  ]);
  // Header: between the 3D/2D switch and the theme button.
  window.EdgeAITech.mountToggle(document.getElementById('headerViewToggle'), 'afterend', { className: 'twin-techtoggle' });
})();

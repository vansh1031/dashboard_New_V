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
      default: break;
    }
  }

  function suggestions() {
    const c = ctx();
    if (c.level === 'plant') return ["What's wrong here?", 'How is this plant doing?', 'Which machine here is most at risk?', 'Energy at this plant', 'How does this 3D view work?'];
    if (c.level === 'region') return ['How is this country doing?', 'Which plant is best?', 'Any critical alerts?', 'Compare Dubai and Indore'];
    return ['How is the UAE doing?', 'Which machine is most at risk?', 'Compare Dubai and Indore', 'Any critical alerts?', 'Which plant uses the most energy?', 'What can you do?'];
  }

  const assistant = window.EdgeAIAssistant.mount({
    name: 'Twin Assistant',
    short: 'the Twin',
    subtitle: 'Answers from the digital twin’s live data',
    engine: 'Rule-based language matching · no AI model · works offline',
    greeting: 'Hi! I know every plant, machine, sensor and alert in this twin. Ask me anything about them, or tap a suggestion.',
    suggestions,
    async answer(q) {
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
    { selector: '#globeQuickBar', place: 'float', text: 'Live plant status from Node.js API', light: true, style: { left: '50%', bottom: 'calc(100% + 6px)', transform: 'translateX(-50%)' } },
    { selector: '.rgn-map__box', place: 'float', text: 'Map: Natural Earth (India official boundary) · SVG Mercator projection', style: { left: '12px', bottom: '84px' } },
    { selector: '.rgn-chart', place: 'before', text: 'Chart.js · 5-day OEE from SQLite (A × P × Q)' },
    { selector: '.rgn-strip', place: 'float', text: 'KPIs refresh every 10 s from the Express REST API', style: { right: '12px', top: '-12px' } },
    { selector: '#viewport-wrap', place: 'float', text: '3D: Three.js r128 · glTF + Draco models · parts tinted by live sensor values', style: { left: '50%', top: '10px', transform: 'translateX(-50%)' } },
    { selector: '#dashTop', place: 'float', text: 'OEE = Availability × Performance × Quality · recomputed every minute', style: { right: '8px', top: '-10px' } },
  ]);
})();

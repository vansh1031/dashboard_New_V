/* One-page architecture (flow chart) of the Digital Twin, opened by the "Architecture" button in the header. */
(function () {
  const spec = {
    title: 'Digital Twin · YASH TwinOps',
    pitch: 'Every plant in the world on one 3D screen: start at the globe and click down to any factory and any machine, with live values and alerts.',
    cols: 4,
    nodes: [
      { id: 'sens', c: 1, r: 1, kind: 'hw', t: 'Machine sensors', tech: 'simulator in the demo', d: 'Temperature, vibration, speed…' },
      { id: 'coll', c: 2, r: 1, kind: 'logic', t: 'Data collector', tech: 'Node.js', d: 'Receives every reading' },
      { id: 'rule', c: 3, r: 1, kind: 'logic', t: 'Rules engine', d: 'Alerts on limits · plant score (OEE) every minute' },
      { id: 'db', c: 4, r: 1, kind: 'store', t: 'Database', tech: 'SQLite', d: 'Last 5 days, on the device' },
      { id: 'api', c: 4, r: 2, kind: 'logic', t: 'Web server', tech: 'Express · port 3007', d: 'Serves the live data' },
      { id: 'twin', c: 3, r: 2, kind: 'ui', icon: 'globe', t: '3D Digital Twin', tech: 'Three.js · globe.gl', d: 'Globe → country → plant → machine' },
      { id: 'bot', c: 2, r: 2, kind: 'ai', t: 'Twin Assistant', d: 'Answers questions from the live data' },
    ],
    edges: [
      { from: 'sens', to: 'coll', label: 'readings every 3 s' },
      { from: 'coll', to: 'rule', label: 'check' },
      { from: 'rule', to: 'db', label: 'save + alerts' },
      { from: 'db', to: 'api', label: 'read' },
      { from: 'api', to: 'twin', label: 'live data every 10 s' },
      { from: 'twin', to: 'bot', label: 'ask / answer', both: true },
    ],
    groups: [{ label: 'Runs on the Jetson, on site', nodes: ['coll', 'rule', 'db', 'api', 'twin', 'bot'] }],
    flow: [
      '**1 → 2** Sensors on every machine send their values every 3 s (a simulator in this demo).',
      '**3** The rules engine checks each value against its limits and scores every plant (OEE).',
      '**4** Everything is saved on the Jetson for 5 days. Nothing goes to the cloud.',
      '**5 → 6** The 3D twin refreshes every 10 s: start at the globe, click down to any machine.',
      '**7** Anyone can ask the Twin Assistant a question in plain English.',
    ],
    benefits: [
      '**One view** of every plant, worldwide',
      'Problems seen in **seconds**, not at the end of the shift',
      'Works on the shop floor **without internet**',
      'The same picture for management and maintenance',
    ],
    facts: [
      ['Runs on', 'Jetson edge computer · offline'],
      ['History', '5 days, on the device'],
      ['Built with', 'Node.js · Three.js · SQLite'],
    ],
  };
  // "Architecture" button, right before this app's "Tech labels" button (kept there if the header re-renders)
  window.APP_ARCH = spec;
  function mount() {
    if (!window.EdgeAIArch || document.querySelector('.eai-archbtn')) return;
    const t = document.querySelector('.eai-techtoggle:not(.eai-archbtn)');
    if (!t) return;
    const cls = [...t.classList].filter((c) => c !== 'eai-techtoggle').join(' ');
    window.EdgeAIArch.mountButton(t, 'beforebegin', spec, { className: cls });
  }
  mount();
  let mt = 0;   // at most one check per half second, however often the page changes
  new MutationObserver(() => { if (!mt) mt = setTimeout(() => { mt = 0; mount(); }, 500); }).observe(document.body, { childList: true, subtree: true });
})();

/* One-page architecture (flow chart) of EDGE AI, opened by the "Architecture" button in the top bar. */
(function () {
  const spec = {
    title: 'EDGE AI · Predictive Maintenance',
    pitch: 'AI listens to a machine’s vibration, warns before it breaks, and stops it by itself if it becomes dangerous.',
    cols: 4,
    nodes: [
      { id: 'mot', c: 1, r: 1, kind: 'hw', icon: 'motor', t: 'Motor sensors', tech: 'vibration · heat · sound', d: 'Fitted on the machine' },
      { id: 'mq', c: 2, r: 1, kind: 'logic', t: 'Message broker', tech: 'MQTT', d: 'Carries the readings several times a second' },
      { id: 'ai', c: 3, r: 1, kind: 'ai', t: 'AI models', tech: 'Random Forest · Isolation Forest', d: 'Fault type, anomaly, remaining life' },
      { id: 'crit', c: 4, r: 1, kind: 'decision', t: 'Critical?', d: 'No → keep watching' },
      { id: 'stop', c: 4, r: 2, kind: 'action', t: 'Automatic stop', tech: 'MQTT STOP', d: 'Machine stops; the operator restarts it' },
      { id: 'db', c: 3, r: 2, kind: 'store', t: 'Database', tech: 'SQLite', d: 'Every reading, result and stop' },
      { id: 'ui', c: 2, r: 2, kind: 'ui', t: 'Live dashboard', tech: 'React · Three.js', d: 'Health, fault, remaining life, 3D machine, assistant' },
    ],
    edges: [
      { from: 'mot', to: 'mq', label: 'readings' },
      { from: 'mq', to: 'ai', label: 'every reading' },
      { from: 'ai', to: 'crit', label: 'diagnosis' },
      { from: 'crit', to: 'stop', label: 'Yes', tone: 'alert' },
      { from: 'ai', to: 'db', label: 'save' },
      { from: 'stop', to: 'db', label: 'log' },
      { from: 'db', to: 'ui', label: 'live updates' },
    ],
    groups: [{ label: 'Runs on the Jetson, on site', nodes: ['mq', 'ai', 'crit', 'stop', 'db', 'ui'] }],
    flow: [
      '**1 → 2** Sensors on the motor send readings several times a second.',
      '**3** The AI compares them with a healthy machine: fault type, anomaly and remaining life.',
      '**4 → 5** If the machine turns critical, it is **stopped automatically**.',
      '**6** Every reading, result and stop is saved on the Jetson.',
      '**7** The team sees it all live, with advice on what to fix.',
    ],
    benefits: [
      '**Fewer surprise breakdowns**',
      'Maintenance **planned**, not rushed',
      'Damage avoided by the **automatic stop**',
      'Machine data **stays in the plant**',
    ],
    facts: [
      ['Runs on', 'Jetson edge computer · offline'],
      ['Finds', 'Bearing, misalignment, imbalance, overheating'],
      ['Built with', 'Python · scikit-learn · React'],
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

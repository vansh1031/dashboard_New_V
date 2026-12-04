/* One-page architecture (flow chart) of Predictive Maintenance, opened by the "Architecture" button in the header. */
(function () {
  const spec = {
    title: 'Predictive Maintenance',
    pitch: 'A low-cost sensor box on a motor tracks its health and predicts when it will need maintenance, before it fails.',
    cols: 4,
    nodes: [
      { id: 'ard', c: 1, r: 1, kind: 'hw', t: 'Sensor box', tech: 'Arduino · 5 sensors', d: 'Temperature, vibration, current, voltage, speed' },
      { id: 'rd', c: 2, r: 1, kind: 'logic', t: 'Data reader', tech: 'USB serial', d: 'One reading per second' },
      { id: 'hi', c: 3, r: 1, kind: 'logic', icon: 'gauge', t: 'Health score', d: '0–100 from all sensors' },
      { id: 'dec', c: 4, r: 1, kind: 'decision', t: 'Unusual or low health?', d: 'No → keep watching' },
      { id: 'log', c: 2, r: 2, kind: 'store', t: 'Data log', tech: 'CSV on the device', d: 'Plus uploaded history' },
      { id: 'ml', c: 3, r: 2, kind: 'ai', t: 'ML Studio', tech: 'scikit-learn · 7 models', d: 'Learns the remaining life' },
      { id: 'al', c: 4, r: 2, kind: 'action', icon: 'bell', t: 'Alert & advice', d: 'What to check, and when' },
    ],
    edges: [
      { from: 'ard', to: 'rd', label: 'USB cable' },
      { from: 'rd', to: 'hi', label: 'readings' },
      { from: 'hi', to: 'dec', label: 'check' },
      { from: 'dec', to: 'al', label: 'Yes', tone: 'alert' },
      { from: 'rd', to: 'log', label: 'save' },
      { from: 'log', to: 'ml', label: 'train' },
      { from: 'ml', to: 'hi', label: 'remaining life' },
    ],
    groups: [{ label: 'Runs on the Jetson, on site', nodes: ['rd', 'hi', 'dec', 'log', 'ml', 'al'] }],
    flow: [
      '**1 → 2** The sensor box sends a reading every second over USB.',
      '**3** The Jetson turns it into a **health score** from 0 to 100.',
      '**4 → 7** Anything unusual or a low score raises an **alert with advice**.',
      '**5 → 6** Readings are saved; **ML Studio** learns from them, no coding needed.',
      '**6 → 3** The trained model adds the **remaining life** to the health score.',
    ],
    benefits: [
      '**Low-cost retrofit** for older machines',
      'Repair **before** the failure',
      'Engineers improve the AI **without coding**',
      'Data **stays in the plant**',
    ],
    facts: [
      ['Hardware', 'Arduino + 5 sensors, on USB'],
      ['Runs on', 'Jetson edge computer · offline'],
      ['Built with', 'Python · scikit-learn · Chart.js'],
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

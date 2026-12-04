/* One-page architecture (flow chart) of the OEE Agent, opened by the "Architecture" button in the header. */
(function () {
  const spec = {
    title: 'Shopfloor OEE Agent',
    pitch: 'Shows how well a production line really runs in one number (OEE), where the time is lost and what to fix first.',
    cols: 4,
    nodes: [
      { id: 'data', c: 1, r: 1, kind: 'store', icon: 'list', t: 'Shift data', d: 'Planned time, stops, parts made, rejects' },
      { id: 'apq', c: 2, r: 1, kind: 'logic', t: 'Availability · Performance · Quality', d: 'Running? Full speed? Good parts?' },
      { id: 'oee', c: 3, r: 1, kind: 'logic', icon: 'gauge', t: 'OEE score', tech: 'A × P × Q', d: '85% is world class' },
      { id: 'dec', c: 4, r: 1, kind: 'decision', t: 'Below target?', d: 'No → keep going' },
      { id: 'loss', c: 4, r: 2, kind: 'logic', icon: 'search', t: 'Find the biggest losses', tech: 'Pareto 80/20' },
      { id: 'what', c: 3, r: 2, kind: 'logic', icon: 'chart', t: 'What-if', d: 'Try a fix, see the new OEE' },
      { id: 'andon', c: 2, r: 2, kind: 'action', icon: 'bell', t: 'e-ANDON ticket', d: 'To maintenance, with response timers' },
      { id: 'ui', c: 1, r: 2, kind: 'ui', t: 'Screens & Copilot', d: 'Overview, losses, tickets; ask in plain English' },
    ],
    edges: [
      { from: 'data', to: 'apq', label: 'pick a line' },
      { from: 'apq', to: 'oee', label: 'multiply' },
      { from: 'oee', to: 'dec', label: 'score' },
      { from: 'dec', to: 'loss', label: 'Yes', tone: 'alert' },
      { from: 'loss', to: 'what', label: 'biggest first' },
      { from: 'what', to: 'andon', label: 'fix it' },
      { from: 'andon', to: 'ui', label: 'status' },
    ],
    groups: [{ label: 'Runs in the browser: no server, no database', nodes: ['data', 'apq', 'oee', 'dec', 'loss', 'what', 'andon', 'ui'] }],
    flow: [
      '**1 → 2** Choose a line: its shift data gives **Availability, Performance and Quality**.',
      '**3** They multiply into the **OEE** score; 85% is world class.',
      '**4 → 5** If it is below target, the **biggest losses** are listed first.',
      '**6** **What-if** shows the gain of a fix before anyone spends money.',
      '**7 → 8** A machine fault becomes an **e-ANDON ticket** for maintenance.',
    ],
    benefits: [
      'Everyone uses the **same number**',
      'Fix the **biggest loss first**',
      'See the **gain** before spending money',
      'Faults reach maintenance **straight away**',
    ],
    facts: [
      ['Runs on', 'Any browser · offline'],
      ['Pages', 'Overview · Losses · Downtime · What-if · e-ANDON'],
      ['Built with', 'HTML · JavaScript'],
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

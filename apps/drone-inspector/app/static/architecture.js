/* One-page architecture (flow chart) of Drone Inspector, opened by the "Architecture" button in the header. */
(function () {
  const spec = {
    title: 'Drone Inspector',
    pitch: 'A drone flies an inspection route by itself while AI spots problems in the video (rust, leaks, hot spots) and writes the report.',
    cols: 4,
    nodes: [
      { id: 'plan', c: 1, r: 1, kind: 'ui', icon: 'map', t: 'Mission plan', d: 'Waypoints and camera angles on a map' },
      { id: 'auto', c: 2, r: 1, kind: 'logic', t: 'Autopilot', tech: 'Tello SDK', d: 'Flies the route step by step' },
      { id: 'dec', c: 3, r: 1, kind: 'decision', t: 'Person under the drone?', d: 'Yes → hover and wait' },
      { id: 'drone', c: 4, r: 1, kind: 'hw', icon: 'drone', t: 'DJI Tello drone', tech: 'Wi-Fi', d: 'Flies and films' },
      { id: 'vis', c: 3, r: 2, kind: 'ai', t: 'Find defects', tech: 'OpenCV · MediaPipe', d: 'Rust, leaks, hot spots, people' },
      { id: 'find', c: 2, r: 2, kind: 'store', t: 'Findings', d: 'Each with photo and position' },
      { id: 'rep', c: 1, r: 2, kind: 'ui', icon: 'list', t: 'Inspection report', d: 'Ready when the drone lands' },
    ],
    edges: [
      { from: 'plan', to: 'auto', label: 'route' },
      { from: 'auto', to: 'dec', label: 'next move' },
      { from: 'dec', to: 'drone', label: 'No → fly', tone: 'ok' },
      { from: 'drone', to: 'vis', label: 'live video', route: 'v' },
      { from: 'vis', to: 'dec', label: 'person check' },
      { from: 'vis', to: 'find', label: 'photo + label' },
      { from: 'find', to: 'rep', label: 'report' },
    ],
    groups: [{ label: 'Runs on the Jetson, on site', nodes: ['plan', 'auto', 'dec', 'vis', 'find', 'rep'] }],
    flow: [
      '**1 → 2** Draw the route on a map; the **autopilot** flies it step by step.',
      '**3** Before every move it checks that **nobody is under the drone**.',
      '**4 → 5** The live video is checked by AI for **rust, leaks and hot spots**.',
      '**6** Each finding is saved with its **photo** and position.',
      '**7** When the drone lands, the **inspection report** is ready.',
    ],
    benefits: [
      'Inspect **high or unsafe places** without climbing',
      'The **same route** every time, so results compare',
      'The **report is ready** at landing',
      'Works **without internet**',
    ],
    facts: [
      ['Drone', 'DJI Tello (or the simulator)'],
      ['Runs on', 'Jetson edge computer · offline'],
      ['Built with', 'Python · FastAPI · OpenCV'],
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

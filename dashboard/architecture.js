/* One-page architecture (flow chart) of the whole EdgeAI platform, opened by the dashboard header button. */
(function () {
  const spec = {
    title: 'EdgeAI Platform',
    pitch: 'One small computer, one screen: six AI applications for the factory, ready at power-on, with no internet and no cloud.',
    cols: 4,
    nodes: [
      { id: 'pw', c: 1, r: 1, kind: 'hw', icon: 'power', t: 'Power on', tech: 'Jetson Orin or PC', d: 'No login, no network needed' },
      { id: 'svc', c: 2, r: 1, kind: 'logic', t: 'Boot service', tech: 'systemd · Windows logon', d: 'Starts the launcher and the screen' },
      { id: 'la', c: 3, r: 1, kind: 'logic', icon: 'apps', t: 'Launcher', tech: 'port 8095', d: 'Knows every application' },
      { id: 'dash', c: 4, r: 1, kind: 'ui', t: 'Dashboard', d: 'One card per application, full screen' },
      { id: 'dec', c: 4, r: 2, kind: 'decision', t: 'App already running?', d: 'Yes → open it at once' },
      { id: 'st', c: 3, r: 2, kind: 'logic', icon: 'power', t: 'Start the app', d: 'On a free port; waits until it answers' },
      { id: 'app', c: 2, r: 2, kind: 'ui', icon: 'apps', t: 'Application opens', d: 'Twin · EDGE AI · Hazard · OEE · Maintenance · Drone' },
      { id: 'sh', c: 1, r: 2, kind: 'ai', icon: 'share', t: 'In every app', d: 'AI assistant · tech labels · architecture' },
    ],
    edges: [
      { from: 'pw', to: 'svc', label: 'boot' },
      { from: 'svc', to: 'la', label: 'starts' },
      { from: 'la', to: 'dash', label: 'opens' },
      { from: 'dash', to: 'dec', label: 'card clicked' },
      { from: 'dec', to: 'st', label: 'No' },
      { from: 'st', to: 'app', label: 'ready' },
      { from: 'app', to: 'sh', label: 'includes' },
    ],
    groups: [{ label: 'All on one edge computer, offline', nodes: ['pw', 'svc', 'la', 'dash', 'dec', 'st', 'app', 'sh'] }],
    flow: [
      '**1 → 2** Switch on the Jetson: the boot service starts by itself.',
      '**3 → 4** The launcher opens the **dashboard**, one card per application.',
      '**5 → 6** Click a card: the app opens, or is **started first** if needed.',
      '**7** The application opens full screen; **‹ Dashboard** goes back.',
      '**8** Every app has the AI assistant, tech labels and this architecture page.',
    ],
    benefits: [
      '**Demo anywhere**, no network needed',
      '**Data never leaves** the site',
      '**One box** instead of six systems',
      'Fits any screen, **laptop to 4K TV**',
    ],
    facts: [
      ['Hardware', 'NVIDIA Jetson Orin (or a PC)'],
      ['Internet', 'only once, to install'],
      ['Applications', '6, on one dashboard'],
    ],
  };
  // "Architecture" button in the dashboard header, left of Refresh
  window.APP_ARCH = spec;
  const r = document.getElementById('refreshBtn');
  if (window.EdgeAIArch && r) window.EdgeAIArch.mountButton(r, 'beforebegin', spec, { className: 'btn dash-archbtn' });
})();

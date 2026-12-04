/* One-page architecture (flow chart) of Hazard Zone Detection, opened by the "Architecture" button in the header. */
(function () {
  const spec = {
    title: 'Hazard Zone Detection',
    pitch: 'A camera guards the danger zone around a machine. If a person steps in, even just a hand, the machine stops in a fraction of a second.',
    cols: 4,
    nodes: [
      { id: 'cam', c: 1, r: 1, kind: 'hw', icon: 'camera', t: 'Camera', tech: 'USB camera', d: 'Films the area around the machine' },
      { id: 'ai', c: 2, r: 1, kind: 'ai', t: 'Find people', tech: 'EfficientDet · MediaPipe', d: 'Bodies, hands and faces in every frame' },
      { id: 'dec', c: 3, r: 1, kind: 'decision', t: 'Person in the danger zone?', d: 'No → machine keeps running' },
      { id: 'stop', c: 4, r: 1, kind: 'action', t: 'Stop machine + buzzer', tech: 'Arduino over USB', d: 'In a fraction of a second' },
      { id: 'zone', c: 3, r: 2, kind: 'logic', icon: 'map', t: 'Danger zone', d: 'Drawn on the video with the mouse' },
      { id: 'ui', c: 2, r: 2, kind: 'ui', t: 'Live screen', tech: 'Flask · video stream', d: 'Video with boxes, status, event log' },
      { id: 'alarm', c: 4, r: 2, kind: 'ui', icon: 'bell', t: 'Operator alerted', d: 'Red status, sound, event log' },
    ],
    edges: [
      { from: 'cam', to: 'ai', label: 'video' },
      { from: 'ai', to: 'dec', label: 'people found' },
      { from: 'dec', to: 'stop', label: 'Yes', tone: 'alert' },
      { from: 'zone', to: 'dec', label: 'zone shape' },
      { from: 'ai', to: 'ui', label: 'video + boxes' },
      { from: 'stop', to: 'alarm', label: 'alarm' },
    ],
    groups: [{ label: 'Runs on the Jetson, on site', nodes: ['ai', 'dec', 'zone', 'ui'] }],
    flow: [
      '**1 → 2** The camera films the area; the AI finds people, even just a **hand**, in every frame.',
      '**3** It checks whether anyone is inside the **danger zone (5)** drawn on screen.',
      '**4** If yes, the Arduino **stops the machine** and sounds the **buzzer** at once.',
      '**6–7** The screen shows the video, the alarm and an event log.',
      '**Fail-safe:** if the camera is lost, the machine stops too.',
    ],
    benefits: [
      '**Protects workers** without fences or light curtains',
      'Reacts **faster than a person** can',
      'Low cost: **standard camera + Arduino**',
      'Video stays **private** on site',
    ],
    facts: [
      ['Reaction', 'a fraction of a second'],
      ['Runs on', 'Jetson edge computer · offline'],
      ['Built with', 'Python · OpenCV · MediaPipe'],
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

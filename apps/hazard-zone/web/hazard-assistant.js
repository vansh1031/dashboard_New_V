// Safety Assistant for the Hazard Zone Detector.
// Uses the shared EdgeAI chat panel (edgeai/edgeai-assistant.js). Rule-based: the question is
// matched to an intent with typo-tolerant word matching (EdgeAIAssistant.nlu), and the answer is
// built from the detector's live state (GET /api/state) and event log (GET /api/log).
// Buttons in answers can start/stop monitoring or switch the video source.
(function () {
  "use strict";
  const A = window.EdgeAIAssistant;
  if (!A) return;
  const nlu = A.nlu;

  const INTENTS = [
    { id: "greet", phrases: ["hi", "hello", "hey", "good morning", "thanks", "thank you", "namaste"] },
    { id: "help", phrases: ["help", "what can you do", "what can i ask", "options"] },
    { id: "tech", weight: 2, phrases: ["how does it work", "how do you work", "which algorithm", "what algorithm", "algorithms", "which model", "what model", "technology", "tech stack", "mediapipe", "efficientdet", "are you an ai", "how do you detect", "how does detection work"] },
    { id: "status", phrases: ["status", "is it safe", "safe", "anyone", "anybody", "someone", "person", "people", "human", "humans", "in the zone", "danger zone", "inside", "what is happening", "whats happening", "now", "situation", "machine", "running", "stopped"] },
    { id: "alarms", weight: 2, phrases: ["alarms", "alarm", "how many alarms", "last alarm", "when was the last", "incidents", "events", "event log", "history", "today"] },
    { id: "detect", weight: 2, phrases: ["what is detected", "detections", "detected", "hands", "hand", "face", "faces", "body", "bodies", "partial", "half body", "upper body", "only humans", "false alarm", "false positive", "animals", "objects"] },
    { id: "camera", weight: 2, phrases: ["camera", "video", "lag", "lagging", "slow", "delay", "fps", "frame rate", "mirror", "mirrored", "flipped", "left right", "opposite"] },
    { id: "zone", weight: 2, phrases: ["zone", "draw zone", "how to draw", "set zone", "define zone", "armed", "disarmed", "reset zone"] },
    { id: "buzzer", weight: 2, phrases: ["buzzer", "arduino", "serial", "siren", "beep", "com port", "usb"] },
    { id: "start", weight: 3, phrases: ["start monitoring", "start", "turn on", "resume monitoring"] },
    { id: "stop", weight: 3, phrases: ["stop monitoring", "turn off", "pause monitoring"] },
    { id: "simulator", weight: 2, phrases: ["simulator", "simulation", "demo", "switch to simulator", "use simulator", "switch to camera", "use camera", "real camera"] },
    { id: "failsafe", weight: 2, phrases: ["fail safe", "failsafe", "camera lost", "camera disconnected", "what if camera"] },
  ];
  const OFF_TOPIC = /\b(weather|joke|movie|song|news|cricket|football|recipe|stock|bitcoin|capital of|president|poem)\b/;

  const CHIPS = ["Is the zone safe?", "How many alarms today?", "What is detected now?", "Which algorithms are used?", "Why was the camera lagging?"];

  async function getJSON(url) {
    const r = await fetch(url, { cache: "no-store" });
    if (!r.ok) throw new Error(r.statusText);
    return r.json();
  }
  async function post(url, body) {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || r.statusText);
    return d;
  }

  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  function dur(s) {
    s = Math.round(s || 0);
    if (s < 90) return `${s} s`;
    if (s < 5400) return `${Math.round(s / 60)} min`;
    return `${(s / 3600).toFixed(1)} h`;
  }
  function ago(t) { return dur(Date.now() / 1000 - t) + " ago"; }
  function clock(t) { return new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }); }

  const STATUS = {
    alarm: ["crit", "ALARM — a person is in the danger zone, the machine is stopped"],
    safe: ["ok", "SAFE — nobody in the danger zone, the machine may run"],
    disarmed: ["warn", "DISARMED — no danger zone is drawn, so nothing is being checked"],
    camera_error: ["crit", "CAMERA ERROR — no video"],
    stopped: ["warn", "STOPPED — monitoring is off"],
    error: ["crit", "ERROR — the detector stopped"],
  };

  function counts(s) {
    const c = { hand: 0, face: 0, body: 0 }, inZone = { hand: 0, face: 0, body: 0 };
    for (const d of s.detections || []) { c[d.kind] = (c[d.kind] || 0) + 1; if (d.in_zone) inZone[d.kind] = (inZone[d.kind] || 0) + 1; }
    return { c, inZone };
  }

  function statusAnswer(s) {
    const [cls, text] = STATUS[s.status] || ["warn", s.status];
    const { c } = counts(s);
    const lines = [`[[${cls}:${text}]]`];
    if (s.running) {
      lines.push(`Video: **${s.source === "simulator" ? "simulator" : "camera"}**, ${s.fps} detections/s. Seeing ${plural(c.body, "person")}, ${plural(c.hand, "hand")}, ${plural(c.face, "face")}.`);
      if (s.parts.length) lines.push(`In the zone: **${s.parts.join(", ")}**.`);
      lines.push(`Buzzer: ${s.buzzer ? "**sounding**" : "off"} · Arduino ${s.serial.connected ? "connected on " + s.serial.port : "not connected"}.`);
    }
    const actions = [];
    if (!s.running) actions.push({ label: "Start monitoring", action: { type: "engine", value: "start" } });
    if (s.status === "disarmed") actions.push({ label: "How do I draw a zone?", action: { type: "ask", value: "how to draw the zone" } });
    return { text: lines.join("\n"), actions, chips: ["How many alarms today?", "What is detected now?", "Show the event log"] };
  }

  async function alarmsAnswer(s, q) {
    const log = await getJSON("/api/log?since=0");
    const hours = nlu.timeWindow(q);
    const since = hours ? Date.now() / 1000 - hours * 3600 : 0;
    const alarms = log.filter((e) => e.level === "alarm" && e.t >= since);
    const st = s.stats || {};
    const lines = [`**${plural(st.alarms || 0, "alarm")}** since monitoring started (${dur(st.uptime)} ago); the machine was stopped for **${dur(st.alarm_seconds)}** in total.`];
    if (st.last_alarm) lines.push(`Last alarm: ${clock(st.last_alarm)} (${ago(st.last_alarm)}).`);
    const rows = log.filter((e) => e.t >= since).slice(-8).reverse().map((e) => [clock(e.t), `[[${e.level === "alarm" ? "crit" : e.level === "ok" ? "ok" : "warn"}:${e.level}]]`, e.msg]);
    return { text: lines.join("\n") + (rows.length ? "\nLatest events:" : ""), table: rows.length ? { head: ["Time", "Level", "Event"], rows } : null, tag: s.source === "simulator" ? "Simulator" : "Live camera" };
  }

  function detectAnswer(s) {
    const { c, inZone } = counts(s);
    const on = s.detectors || {};
    const rows = [["Person (body)", on.body || s.source === "simulator" ? "on" : "off", c.body, inZone.body],
                  ["Hand", on.hand || s.source === "simulator" ? "on" : "off", c.hand, inZone.hand],
                  ["Face", on.face || s.source === "simulator" ? "on" : "off", c.face, inZone.face]];
    return {
      text: "Only **people** are detected. The person detector is limited to the COCO “person” class, so machines, boxes, animals or shadows never trigger it, and it also finds people who are only partly in view (head to waist). Hands and faces are human-only models too.",
      table: { head: ["Detector", "State", "Seen", "In zone"], rows },
      chips: ["Which algorithms are used?", "Is the zone safe?"],
    };
  }

  function cameraAnswer(s) {
    const st = s.settings || {};
    return {
      text: [
        `Camera ${st.camera_index} at ${s.frame.w}×${s.frame.h}, detection running at **${s.fps}/s** on a ${st.detect_width}-px copy.`,
        "Lag fix: the camera is read in its own thread that keeps **only the newest frame**, so the picture never falls behind while detection works; the video streams at the camera's own rate, and MJPG is requested so USB cameras reach 30 fps at 720p.",
        `Mirror: **${st.mirror ? "on" : "off"}** — ${st.mirror ? "moving right shows as right on screen, like a mirror" : "the picture is shown as the camera sees it"}. Change it in Settings → Detection.`,
      ].join("\n"),
      actions: [{ label: st.mirror ? "Turn mirror off" : "Turn mirror on", action: { type: "settings", value: { mirror: !st.mirror } } }],
    };
  }

  function techAnswer() {
    return {
      text: "How the Hazard Zone Detector works:",
      table: { head: ["Part", "Technology"], rows: [
        ["Person detection", "MediaPipe Object Detector · EfficientDet-Lite0 (COCO), “person” class only"],
        ["Hands", "MediaPipe Hand Landmarker · 21 key points per hand"],
        ["Faces", "MediaPipe Face Detector · BlazeFace short-range"],
        ["Zone check", "OpenCV point-in-polygon on normalised coordinates"],
        ["Capture", "OpenCV VideoCapture in its own thread, newest frame only"],
        ["Video to browser", "Flask MJPEG stream + Server-Sent Events for the state"],
        ["Buzzer", "Arduino over USB serial (pyserial): D = alarm, S = stop"],
        ["This assistant", "Rule-based intent matching · works offline"],
      ] },
    };
  }

  function help() {
    return { text: "Ask me about the danger zone. For example:\n• **Is the zone safe?**\n• **How many alarms in the last hour?**\n• **What is detected now?**\n• **Why was the camera lagging?** · **Is the image mirrored?**\n• **Start / stop monitoring** · **Switch to simulator**\n• **Which algorithms are used?**", chips: CHIPS };
  }

  async function answer(q) {
    const t = nlu.normalize(q);
    if (OFF_TOPIC.test(t)) return { text: "I can only help with the hazard zone: people in the zone, alarms, the camera, the buzzer and how detection works.", chips: CHIPS };
    let s;
    try { s = await getJSON("/api/state"); } catch (e) { return { text: "I can't reach the detector right now." }; }
    const m = nlu.matchIntent(q, INTENTS);
    if (!m) return { text: "Sorry, I didn't get that. Ask about the zone, alarms, detections, the camera or the buzzer.", chips: CHIPS };
    switch (m.id) {
      case "greet": return { text: "Hello! Ask me whether the zone is safe, or tap a suggestion.", chips: CHIPS };
      case "help": return help();
      case "tech": return techAnswer();
      case "alarms": return alarmsAnswer(s, q);
      case "detect": return detectAnswer(s);
      case "camera": return cameraAnswer(s);
      case "zone": return {
        text: (s.zone.length >= 3 ? `The danger zone is **armed** (${s.zone.length} points).` : "No danger zone is drawn, so monitoring is **disarmed**.")
          + "\nTo draw one: press **Draw zone** under the video, click the corners of the area, then **Arm zone**. Points are stored as fractions of the image, so the zone stays in place if the resolution changes.",
      };
      case "buzzer": return {
        text: `Arduino buzzer: ${s.serial.connected ? `**connected** on ${s.serial.port}` : "**not connected**"}. It is ${s.buzzer ? "**sounding**" : "silent"}.\nThe detector sends “D” to sound it and “S” to stop it, after ${s.settings.grace_frames} clear frames.`,
        actions: [{ label: "Test buzzer (1 s)", action: { type: "buzzer" } }],
      };
      case "failsafe": return { text: `Fail-safe is **${s.settings.fail_safe ? "on" : "off"}**: ${s.settings.fail_safe ? "if the camera is lost while a zone is armed, the buzzer sounds and the machine stays stopped until video is back." : "a lost camera only pauses monitoring."}` };
      case "start": return s.running ? { text: "Monitoring is already running." } : { text: "Start monitoring?", actions: [{ label: "Start monitoring", action: { type: "engine", value: "start" } }] };
      case "stop": return s.running ? { text: "Stop monitoring? The zone will not be watched until you start it again.", actions: [{ label: "Stop monitoring", action: { type: "engine", value: "stop" } }] } : { text: "Monitoring is already stopped." };
      case "simulator": {
        const toCam = /camera|real/.test(t) && !/simulat/.test(t);
        const want = toCam ? "camera" : "simulator";
        if (s.source === want) return { text: `The video source is already the **${want}**.` };
        return { text: `Switch the video source to the **${want}**?`, actions: [{ label: `Use ${want}`, action: { type: "settings", value: { source: want } } }] };
      }
      default: return statusAnswer(s);
    }
  }

  const assistant = A.mount({
    name: "Safety Assistant",
    short: "Safety AI",
    subtitle: "Answers from the live detector",
    engine: "Rule-based language matching · works offline",
    greeting: "Hi! I watch the danger zone. Ask me if it is safe, about alarms, the camera or how detection works.",
    suggestions: () => CHIPS,
    answer,
    async onAction(a) {
      try {
        if (a.type === "engine") { await post("/api/engine", { action: a.value }); assistant.ask(a.value === "start" ? "status" : "status"); }
        else if (a.type === "settings") { await post("/api/settings", a.value); assistant.ask("camera"); }
        else if (a.type === "buzzer") { await post("/api/buzzer/test", {}); }
        else if (a.type === "ask") { assistant.ask(a.value); }
      } catch (e) { alert(e.message); }
    },
  });

  window.EdgeAITech.register([
    { selector: "#stageFrame", place: "float", text: "MediaPipe: EfficientDet-Lite0 (person only) · Hand Landmarker · BlazeFace", dark: true, style: { left: "12px", top: "12px", zIndex: "6" } },
    { selector: ".toolbar", place: "float", text: "Zone: OpenCV point-in-polygon on normalised coordinates", style: { left: "0", bottom: "-26px" } },
    { selector: ".machine-card", place: "inside", text: "Arduino buzzer over USB serial (pyserial) · SVG machine animation" },
    { selector: ".detect-grid", place: "after", text: "Detections at the detection rate; video streamed separately (MJPEG)" },
    { selector: "#logBtn", place: "float", text: "Live state via Server-Sent Events (Flask)", style: { right: "-7px", top: "-7px" } },
  ]);
  // Header: just before the Camera / Simulator switch.
  window.EdgeAITech.mountToggle(document.getElementById("sourceSwitch"), "beforebegin", { className: "hz-techtoggle" });
})();

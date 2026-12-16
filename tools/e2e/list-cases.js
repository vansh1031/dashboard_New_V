// Writes docs/TEST_CASES.md from the test suites (so the document and the runner never disagree).
const fs = require('fs');
const path = require('path');
const APPS = [
  ['platform', 'Launcher and dashboard', 'PL'],
  ['digital_twin', 'Digital Twin', 'DT'],
  ['edge_ai', 'EDGE AI', 'EA'],
  ['hazard', 'Hazard Zone', 'HZ'],
  ['predictive', 'Predictive Maintenance', 'PM'],
  ['drone', 'Drone Inspector', 'DR'],
  ['oee', 'OEE Agent', 'OE'],
];
const COMMON = [
  ['C1', 'Splash shows the app name and goes away'],
  ['C2', 'Page fits 1366×768 sideways (no horizontal scroll)'],
  ['C3', '"Dashboard" button bottom-left, widens on hover, goes back to the dashboard'],
  ['C4', 'Ask-AI robot opens the chat, answers a suggestion, Esc closes'],
  ['C5', 'Tech labels switch hides and shows the (i) markers'],
  ['C6', 'Architecture pop-up opens, fits the screen and closes'],
];
let md = `# Test cases

Every case below is automated: \`node tools/e2e/run.js\` (all apps) or \`node tools/e2e/run.js hazard drone\`
(some), with the launcher running. Results go to \`tools/e2e/out/report.md\`, screenshots to \`tools/e2e/out/\`.
The browser window is 1366×768 (a small monitor at 100 % zoom) unless the case says otherwise.
Each case leaves the data as it found it (test models, captures, reports, moved machines and zones are put back).

`;
for (const [file, name, P] of APPS) {
  const src = fs.readFileSync(path.join(__dirname, file + '.js'), 'utf8');
  const cases = [];
  if (/common\(s,/.test(src)) COMMON.forEach(([id, t]) => { if (!(id === 'C4' && /noAssistant: true/.test(src))) cases.push([`${P}-${id}`, t]); });
  for (const m of src.matchAll(/tc\(\s*'([^']+)',\s*'([^']+)'/g)) cases.push([m[1], m[2]]);
  for (const m of src.matchAll(/\['(\w+-[\w-]+)',\s*'#nav\w+',\s*'([^']+)'/g)) cases.push([m[1], m[2]]);
  for (const m of src.matchAll(/\['(EA-\d+)',\s*'([^']+)'/g)) cases.push([m[1], `Scenario "${m[2]}" → the AI names that fault`]);
  if (file === 'platform') ['digital_twin', 'edge_ai', 'hazard_zone', 'oee_agent', 'predictive_maintenance', 'drone_inspector']
    .forEach((k) => cases.push(['PL-7-' + k.split('_')[0], `Card opens ${k} on its own host (own zoom) and "Dashboard" comes back`]));
  const num = (id) => { const m = id.match(/-(C)?(\d+)/); return m ? (m[1] ? 0 : 1000) + +m[2] + (/b$/.test(id) ? 0.5 : 0) : 9999; };
  cases.sort((a, b) => num(a[0]) - num(b[0]));
  md += `## ${name}\n\n| ID | What is checked |\n|---|---|\n` + cases.map(([i, t]) => `| ${i} | ${t} |`).join('\n') + '\n\n';
}
md += `## Checked by hand (cannot be automated here)

| ID | What is checked |
|---|---|
| M-1 | On the Jetson kiosk: Ctrl + in one app, open another app → it keeps its own zoom; reboot → zoom remembered |
| M-2 | After \`git pull\` + \`sudo systemctl restart edgeai\`: all six cards say Running within a minute |
| M-3 | Kill an app (\`pkill -f hazard_server\`): the launcher restarts it ("repaired and restarted") |
| M-4 | Power the Jetson off for a few hours: Digital Twin reports still show every day (gap filled) |
| M-5 | 45-inch TV at 1920×1080: text sharp, nothing blurred, cards readable from 3 m |
| M-6 | Hazard Zone with a real USB camera and the Arduino buzzer |
| M-7 | Drone Inspector with a real Tello on its Wi-Fi |
| M-8 | No network cable: every app still opens and works (offline) |
| M-9 | Jetson: first opening of a Digital Twin showroom after boot shows the machines within a few seconds |
`;
fs.writeFileSync(path.join(__dirname, '../../docs/TEST_CASES.md'), md);
console.log('docs/TEST_CASES.md written');

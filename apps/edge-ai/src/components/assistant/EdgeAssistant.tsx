import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { API_BASE, BACKEND_PORT } from '@/services/api';

// Edge Assistant: the shared EdgeAI chat panel (public/edgeai/edgeai-assistant.js, loaded in
// index.html) answering from this machine's live data via POST /api/assistant (backend/assistant.py).
// Labels go inside the wrapper divs marked data-assist (never as siblings React doesn't know about).
// Also registers the "tech labels" that name the algorithm / library behind each part when pitching.

type Action = { type: 'route'; to: string } | { type: 'scroll'; target: string };

interface AssistantHandle { open(): void; close(): void; refreshChips?(): void }
interface EdgeAIGlobal {
  mount(opts: Record<string, unknown>): AssistantHandle;
}
interface EdgeAITechGlobal {
  register(labels: { selector: string; text: string; place?: string; style?: Record<string, string> }[]): void;
}
declare global {
  interface Window {
    EdgeAIAssistant?: EdgeAIGlobal;
    EdgeAITech?: EdgeAITechGlobal;
    EdgeAssistant?: AssistantHandle;
  }
}

const TECH_LABELS = [
  { selector: '[data-assist="sensors"]', place: 'float', style: { right: '-7px', top: '-7px', zIndex: '2' }, text: 'Live MQTT sensor stream → Flask API → Server-Sent Events · ISO 10816 limits' },
  { selector: '[data-assist="prediction"]', place: 'float', style: { right: '-7px', top: '-7px', zIndex: '2' }, text: 'Random Forest (severity + fault type) · Isolation Forest anomaly score · EMA health · RUL trend' },
  { selector: '[data-assist="machine3d"]', place: 'float', text: '3D: Three.js (WebGL) · parts coloured by live sensor levels', style: { left: '12px', bottom: '34px' } },
  { selector: '[data-assist="fault"]', place: 'inside', text: 'Fault classifier: scikit-learn Random Forest, rule fallback on thresholds' },
  { selector: '[data-assist="control"]', place: 'inside', text: 'Auto-shutdown: MQTT publish STOP (1) / RUN (0) with audit log in SQLite' },
  { selector: '[data-assist="forecast"]', place: 'float', style: { right: '12px', top: '-14px', zIndex: '1' }, text: 'Forecast: linear trend of the last 30 readings · Recharts' },
  { selector: '[data-assist="charts"]', place: 'float', style: { right: '12px', top: '-14px', zIndex: '1' }, text: 'Recharts (SVG) · history from SQLite, live points appended' },
  { selector: '[data-assist="recommendations"]', place: 'inside', text: 'Rule engine: advice from fault type + severity' },
  { selector: '[data-assist="alerts"]', place: 'inside', text: 'Alerts stored in SQLite · operator acknowledgement' },
  // Demo (what-if) page
  { selector: '[data-assist="demo-controls"]', place: 'float', style: { right: '10px', top: '10px', zIndex: '2' }, text: 'What-if values sent to the Flask demo session · own SensorBuffer, never touches the live machine · values glide back after 10 s' },
  { selector: '[data-assist="demo-fault"]', place: 'inside', text: 'Random Forest fault type · vibration signature (dominant axis, acceleration vs velocity) when only some values are changed' },
  { selector: '[data-assist="demo-control"]', place: 'inside', text: 'Same shutdown rules as live · STOP / RUN only shown as "would send", never published on MQTT' },
  { selector: '[data-assist="demo-charts"]', place: 'float', style: { right: '10px', top: '10px', zIndex: '2' }, text: 'Recharts (SVG) · EMA health index and sensor history of this demo session' },
];

function scrollTo(target: string) {
  const el = document.querySelector<HTMLElement>(`[data-assist="${target}"]`);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.add('assist-flash');
  setTimeout(() => el.classList.remove('assist-flash'), 1600);
}

export default function EdgeAssistant() {
  const navigate = useNavigate();
  const location = useLocation();
  const navRef = useRef(navigate);
  const pathRef = useRef(location.pathname);
  navRef.current = navigate;
  pathRef.current = location.pathname;

  useEffect(() => {
    const lib = window.EdgeAIAssistant;
    if (!lib || window.EdgeAssistant) return;

    const go = (action: Action) => {
      if (!action) return;
      if (action.type === 'route') navRef.current(action.to);
      if (action.type === 'scroll') {
        window.EdgeAssistant?.close();   // the panel would cover the right-hand column
        if (pathRef.current !== '/') {
          navRef.current('/');
          setTimeout(() => scrollTo(action.target), 700);
        } else scrollTo(action.target);
      }
    };

    window.EdgeAssistant = lib.mount({
      name: 'Edge Assistant',
      short: 'Edge AI',
      subtitle: 'Answers from this machine’s live sensor data',
      engine: 'Rule-based language matching · works offline',
      greeting: 'Hi! I watch this machine’s sensors and ML predictions. Ask me how it is doing, what fault it has, or tap a suggestion.',
      suggestions: () => pathRef.current === '/history'
        ? ['Show vibration trend last 30 minutes', 'Any alerts?', 'How is the machine?']
        : ['How is the machine?', 'What fault is it?', 'Failure risk and RUL', 'Show temperature trend', 'What should I do?', 'Which algorithms are used?'],
      async answer(q: string) {
        try {
          const res = await fetch(`${API_BASE}/api/assistant`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ q }),
          });
          if (!res.ok) throw new Error(String(res.status));
          return await res.json();
        } catch {
          return { text: `I can’t reach the EDGE AI backend (port ${BACKEND_PORT}) right now, so I have no machine data. Is it running?` };
        }
      },
      onAction: go,
    });

    window.EdgeAITech?.register(TECH_LABELS);
  }, []);

  return null;
}

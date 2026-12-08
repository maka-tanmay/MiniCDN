import {recordHarbor} from './shift.js';

const byId = id => document.getElementById(id);
const map = byId('harbor');
const relayButtons = [...document.querySelectorAll('[data-relay]')];
const tray = byId('clips');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let state;
let selected = null;
let busy = false;
let connected = false;
let revision = 0;
let pollTimer;
let playbackTimer;
let trace = {route: null, step: 0};
let clipSignature = '';
let resultSignature = '';

function write(id, value) {
  const node = byId(id);
  if (node.textContent !== String(value)) node.textContent = value;
}

function nameOf(id) {
  if (!id) return '';
  return state.clips.find(clip => clip.id === id)?.name ?? id;
}

function showError(message) {
  write('error', message);
  byId('error').hidden = !message;
  byId('dispatch-controls').hidden = state?.wave === 0 && state.phase !== 'error' && !message;
}

function point(element) {
  const surface = map.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  return [box.left - surface.left + box.width / 2, box.top - surface.top + box.height / 2];
}

function drawRoute() {
  const canvas = byId('harbor-routes');
  const {width, height} = canvas.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(height * scale)) {
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, width, height);
  if (!trace.route) return;

  function segment(from, to, warning) {
    const [x, y] = from;
    const [endX, endY] = to;
    const midX = (x + endX) / 2;
    ctx.strokeStyle = warning ? '#ffbe76' : '#bcf2c4';
    ctx.lineWidth = 2.5;
    ctx.setLineDash(warning ? [6, 6] : []);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(midX, Math.min(y, endY) - 22, endX, endY);
    ctx.stroke();
  }

  for (const event of trace.route.path.slice(0, trace.step)) {
    const relay = relayButtons.find(button => button.dataset.relay === event.node);
    if (!relay || relay.hidden) continue;
    const reached = event.status === 'HIT' || event.status === 'MISS';
    segment(point(byId('viewer-node')), point(relay), !reached);
    if (event.status === 'MISS' || event.status === 'origin unavailable') {
      segment(point(relay), point(byId('origin-node')), !reached);
    }
  }
}

function eventText(event) {
  const relay = `Relay ${event.node}`;
  if (event.status === 'HIT') return `${relay} served its saved copy. That’s a cache hit.`;
  if (event.status === 'MISS') return `${relay} had no usable copy. It fetched one from the origin. That’s a cache miss.`;
  if (event.status === 'origin unavailable') return `${relay} had no copy and could not reach the origin.`;
  if (event.status === 'invalid') return `${relay} returned the wrong content. The client tried the next route.`;
  return `${relay} could not be reached. The client tries the next listed relay if one is available.`;
}

function showTrace(route, step) {
  trace = {route, step};
  for (const button of relayButtons) delete button.dataset.route;
  if (!route) {
    drawRoute();
    return;
  }
  write('viewer-name', route.viewer);
  const event = route.path[step - 1];
  const current = relayButtons.find(button => button.dataset.relay === event?.node);
  if (current) current.dataset.route = route.served === event.node ? 'delivered' : 'attempted';
  write('event-count', `Event ${step} of ${route.path.length}`);
  const summary = event ? eventText(event) : 'The viewer sends a request.';
  const end = step === route.path.length;
  const outcome = end && !route.served ? ' Delivery failed.' : '';
  write('route-trace', `${route.viewer} · ${nameOf(route.clip)}. ${summary}${outcome}`);
  byId('route-prev').disabled = step <= 1;
  byId('step').disabled = end;
  drawRoute();
}

function stopPlayback() {
  clearInterval(playbackTimer);
  playbackTimer = undefined;
  write('replay', 'Replay trace');
}

function seekTrace(step) {
  if (!trace.route) return;
  stopPlayback();
  showTrace(trace.route, step);
}

function playTrace() {
  if (playbackTimer) return stopPlayback();
  const route = trace.route;
  if (!route) return;
  showTrace(route, 1);
  if (route.path.length < 2) return;
  write('replay', 'Pause replay');
  playbackTimer = setInterval(() => {
    if (trace.step >= route.path.length) return stopPlayback();
    showTrace(route, trace.step + 1);
  }, reducedMotion.matches ? 1100 : 850);
}

function renderChoices(planning) {
  const signature = JSON.stringify(state.clips);
  if (signature !== clipSignature) {
    tray.replaceChildren(...state.clips.map(clip => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.clip = clip.id;
      button.textContent = clip.name;
      return button;
    }));
    clipSignature = signature;
  }
  for (const button of tray.querySelectorAll('button')) {
    button.disabled = !planning || busy || !connected;
    button.setAttribute('aria-pressed', String(button.dataset.clip === selected));
  }
}

function renderBoard(planning, running, preparing) {
  const live = state.live;
  const intro = state.wave === 0;
  const copyAvailable = intro && state.phase === 'complete' && !state.result.hits;
  for (const button of relayButtons) {
    const relay = button.dataset.relay;
    const offline = state.fault.relay === relay;
    const planned = state.plan?.relay === relay && planning;
    const eligible = state.legal.includes(relay);
    button.hidden = intro && !eligible;
    button.disabled = !eligible || busy || !connected || (intro ? !copyAvailable : !planning || !selected);
    button.dataset.offline = String(offline);
    button.dataset.planned = String(planned);
    button.dataset.eligible = String(eligible && (intro ? copyAvailable : planning && Boolean(selected)));
    const clip = nameOf(planned ? state.plan.clip : state.slots[relay]);
    const status = offline ? (live?.ready ? 'Offline' : 'Out this wave') : planned ? 'Queued' : clip ? 'Copy ready' : 'Online';
    const showCopyAction = copyAvailable && eligible;
    const slot = showCopyAction ? 'Save a copy here' : intro ? clip ? 'Festival video' : 'No copy yet' : clip || 'Empty slot';
    const health = intro ? showCopyAction ? 'For the next play' : planned ? 'Copy queued' : clip ? 'Copy in cache' : 'Local cache' : status;
    button.querySelector('.slot').textContent = slot;
    button.querySelector('.health').textContent = health;
    button.setAttribute('aria-label', `Relay ${relay}, ${slot}, ${health}`);
  }
  const originOffline = state.fault.origin && Boolean(live?.ready);
  byId('origin-node').dataset.offline = String(originOffline);
  write('origin-label', intro ? 'Video library' : 'Origin archive');
  write('origin', intro ? 'Original video' : originOffline ? 'Offline' : state.fault.origin ? 'Out this wave' : 'Online');
  write('map-hint', preparing ? 'Preparing the relays' : running ? 'Wave in motion' : planning ?
    selected ? 'Choose a highlighted relay' : 'Choose a clip first' : 'Recorded route');
  byId('map-hint').hidden = intro;
  byId('wave-live').hidden = intro || !running || preparing;
  if (!intro && running && !preparing) write('wave-live', `${live.completed} of ${live.total} handled`);
  const action = byId('viewer-action');
  const warm = intro && state.plan;
  const readyForStorm = intro && state.phase === 'complete' && state.result.hits;
  action.hidden = !intro || (!planning && !readyForStorm);
  action.disabled = busy || !connected;
  write('viewer-action', readyForStorm ? 'Face the storm' : warm ? 'Play again' : 'Play the video');
}

function renderDemand() {
  const plan = state.phase === 'planning' ? state.plan : null;
  const forecast = state.demand.map(group => {
    const item = document.createElement('li');
    item.className = 'demand-item';
    if (plan && group.path.includes(plan.relay)) {
      if (group.clip === plan.clip) item.dataset.affected = 'gain';
      if (group.clip === plan.replaces) item.dataset.affected = 'replace';
    }
    const label = document.createElement('span');
    label.textContent = `${group.region} · ${nameOf(group.clip)}`;
    const route = document.createElement('span');
    route.textContent = `${group.count} via ${group.path.join(' → ')}`;
    item.append(label, route);
    return item;
  });
  byId('demand').replaceChildren(...forecast);
}

function renderResult() {
  const result = state.result;
  const signature = JSON.stringify({wave: state.wave, result});
  if (resultSignature === signature) return;
  resultSignature = signature;
  stopPlayback();
  write('result-title', `${result.delivered} of ${result.total} delivered`);
  const scores = [['Served from cache', result.hits], ['Origin during wave', result.origin], ['Prep requests', result.prep]];
  byId('scores').replaceChildren(...scores.map(([label, value]) => {
    const group = document.createElement('div');
    const key = document.createElement('dt');
    const count = document.createElement('dd');
    key.textContent = label;
    count.textContent = value;
    group.append(key, count);
    return group;
  }));
  write('consequence', 'The origin was offline. A viewer could get a clip only from a reachable relay with a copy.');
  const previous = state.previous;
  byId('comparison').hidden = !previous;
  if (previous) {
    const delta = result.delivered - previous.delivered;
    const changed = delta > 0 ? `${delta} more delivered` : delta < 0 ? `${-delta} fewer delivered` : 'Same number delivered';
    write('comparison', `${changed} on the same wave. Previous ${previous.delivered}/${previous.total} · now ${result.delivered}/${result.total}.`);
  }
  const finalWave = state.wave + 1 >= state.wave_count;
  byId('next').hidden = finalWave;
  byId('log').hidden = !finalWave;
  byId('routes').replaceChildren(...result.routes.map((route, index) => {
    const outcome = route.served ? `served by ${route.served}` : 'unavailable';
    return new Option(`${index + 1}. ${route.viewer} · ${nameOf(route.clip)} · ${outcome}`, String(index));
  }));
  if (result.routes.length) showTrace(result.routes[0], 1);
  recordHarbor(state);
}

function render(next) {
  const sameWave = state?.wave === next.wave;
  const priorPhase = state?.phase;
  state = next;
  if (!sameWave || !state.clips.some(clip => clip.id === selected)) selected = null;
  const planning = state.phase === 'planning';
  const running = state.phase === 'running';
  const preparing = running && !state.live?.ready;
  const complete = state.phase === 'complete';
  const failed = state.phase === 'error';
  const intro = state.wave === 0;
  byId('board').dataset.intro = String(intro);
  map.dataset.phase = state.phase;
  write('wave-title', state.title);
  write('goal', state.goal);
  byId('goal').hidden = intro;
  write('wave-count', `Wave ${state.wave + 1} of ${state.wave_count}`);
  renderChoices(planning);
  renderBoard(planning, running, preparing);
  renderDemand();
  byId('choose').hidden = intro || (!planning && !running);
  byId('review').hidden = intro || !complete;
  byId('routes-panel').hidden = intro || !complete;
  byId('demand').parentElement.hidden = intro;
  byId('recover').hidden = !failed;
  byId('clips').hidden = running;
  byId('clips').dataset.primary = String(planning && !selected && !state.plan);
  write('action-title', running ? 'Dispatching the wave' : 'Choose a clip');
  write('instruction', preparing ? 'Starting local servers and preparing your copies.' :
    running ? 'The next route appears when a real request finishes.' : 'Select a clip, then tap a relay slot on the map.');
  byId('send').disabled = busy || !planning || !connected;
  byId('send').classList.toggle('primary', Boolean(state.plan) && !running);
  write('send', preparing ? 'Preparing…' : running ? 'Delivering…' : 'Send wave');
  const plan = preparing || planning ? state.plan : null;
  byId('plan').hidden = !plan;
  byId('undo').hidden = !planning || !plan;
  byId('undo').disabled = busy || !connected;
  if (plan) {
    const clip = nameOf(plan.clip);
    const verb = running ? 'Preparing' : 'Queued';
    const replace = plan.replaces ? ` Replaces ${nameOf(plan.replaces)}.` : '';
    const cost = plan.cost ? '1 origin request to prepare.' : 'Already cached. No prep request.';
    write('plan', `${verb} ${clip} on Relay ${plan.relay}.${replace} ${cost}`);
  }
  byId('route-trace').hidden = intro && planning && !state.plan;
  if (complete) {
    renderResult();
    if (intro) {
      write('route-trace', state.result.hits
        ? 'Jo got the video from Relay A’s saved copy. The library handled 0 requests on this play. That’s a cache hit.'
        : 'Relay A had no copy when Jo pressed play. It fetched the video from the library, then passed it to Jo. That’s a cache miss.');
    }
  }
  else {
    resultSignature = '';
    stopPlayback();
    const route = running ? state.live?.route : null;
    showTrace(route, route?.path.length ?? 0);
    if (!route) {
      write('viewer-name', state.demand[0]?.viewer ?? 'Jo');
      const message = failed ? 'The video request stopped.' : intro
        ? planning ? 'Relay A will save a copy before Jo plays again.' : 'Jo is waiting for the video…'
        : planning ? 'Viewer requests will appear here.' : 'Waiting for the first measured request…';
      write('route-trace', message);
    }
  }
  for (const id of ['retry', 'next', 'recover', 'reset']) byId(id).disabled = busy || running || !connected;
  byId('reset').hidden = intro && planning && !state.plan && !state.previous;
  showError(state.error || '');
  if (complete && priorPhase === 'running') {
    const nextControl = intro ? state.result.hits ? byId('viewer-action') : relayButtons[0] : byId('result-title');
    nextControl.focus({preventScroll: true});
  }
}

async function request(payload) {
  const options = payload ? {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload)} : {};
  const response = await fetch('/api/harbor', {...options, signal: AbortSignal.timeout(6000)});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'The harbor could not apply that action.');
  return data;
}

function schedule() {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, state?.phase === 'running' ? 160 : 1000);
}

async function poll() {
  if (busy) return schedule();
  const started = revision;
  try {
    const next = await request();
    if (started === revision && !busy) {
      const reconnect = !connected;
      connected = true;
      if (reconnect || JSON.stringify(next) !== JSON.stringify(state)) render(next);
    }
  } catch {
    if (started === revision) {
      connected = false;
      if (state) render(state);
      showError('Connection lost. Reconnecting to the harbor…');
    }
  } finally {
    schedule();
  }
}

async function act(action, details = {}) {
  if (busy || !connected) return;
  revision += 1;
  busy = true;
  render(state);
  try {
    const next = await request({action, ...details});
    busy = false;
    render(next);
    if (['next', 'retry', 'reset'].includes(action)) {
      byId(next.wave === 0 ? 'viewer-action' : 'action-title').focus({preventScroll: true});
    }
    if (action === 'stage') {
      const nextControl = next.wave === 0 ? byId('viewer-action') : relayButtons.find(button => button.dataset.relay === details.relay);
      nextControl?.focus({preventScroll: true});
    }
  } catch (error) {
    busy = false;
    render(state);
    showError(error.message);
  } finally {
    schedule();
  }
}

tray.addEventListener('click', event => {
  const button = event.target.closest('[data-clip]');
  if (!button) return;
  selected = button.dataset.clip;
  render(state);
});
for (const button of relayButtons) button.addEventListener('click', () => {
  const clip = state.wave === 0 ? state.clips[0].id : selected;
  act('stage', {clip, relay: button.dataset.relay});
});
byId('viewer-action').addEventListener('click', () => act(state.phase === 'complete' ? 'next' : 'run'));
for (const [id, action] of [['send', 'run'], ['undo', 'undo'], ['retry', 'retry'], ['recover', 'retry'], ['next', 'next'], ['reset', 'reset']]) {
  byId(id).addEventListener('click', () => act(action));
}
byId('routes').addEventListener('change', event => {
  stopPlayback();
  showTrace(state.result.routes[Number(event.target.value)], 1);
});
byId('route-prev').addEventListener('click', () => seekTrace(trace.step - 1));
byId('step').addEventListener('click', () => seekTrace(trace.step + 1));
byId('replay').addEventListener('click', playTrace);
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && state?.phase === 'planning' && state.plan) act('undo');
});
new ResizeObserver(drawRoute).observe(map);
poll();

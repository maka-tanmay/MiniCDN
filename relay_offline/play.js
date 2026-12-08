import {recordHarbor} from './shift.js';
import {clips, locations, outcomes, pierReply} from './play-story.js';
import {dashboardNote, deliveryNote, introTripNote, traceNote} from './play-lessons.js';
import {flow, placementPreview} from './play-flow.js';

const byId = id => document.getElementById(id);
const map = byId('harbor');
const relayButtons = [...document.querySelectorAll('[data-relay]')];
const tray = byId('clips');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const signal = byId('signal');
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
let flowSignature = '';
let motionPaused = false;
let signalFlight;
let joArrival;
let signalSignature = '';
const jo = byId('viewer-node');
const joFrames = [...jo.querySelectorAll('.jo-frame')];
let joFrame = 0;

function write(id, value) {
  const node = byId(id);
  if (node.textContent !== String(value)) node.textContent = value;
}

function showLesson(lesson, anchor) {
  const card = byId('learning-note');
  const destination = byId(anchor);
  if (card.parentElement !== destination) destination.append(card);
  card.hidden = false;
  for (const [field, value] of Object.entries(lesson)) write(`learning-${field}`, value);
}

function showStateLesson(previous) {
  const {phase, wave, live, plan, tower_built: built} = state;
  if (previous?.wave === wave && previous.phase === phase && previous.live?.ready === live?.ready &&
      previous.tower_built === built && (wave > 0 || previous.live?.completed === live?.completed)) return;
  const anchor = wave === 0 ? 'board-lesson' : 'controls-lesson';
  if (['running', 'awaiting_replay', 'complete'].includes(phase)) {
    showLesson(deliveryNote(state), anchor);
  } else if (phase === 'planning') {
    if (wave === 0 && built) showLesson(dashboardNote('build', state), 'board-lesson');
    else if (plan) showLesson(dashboardNote('stage', state), 'board-lesson');
    else if (state.previous) showLesson(dashboardNote('retry', state), anchor);
    else if (wave > 0) showLesson(dashboardNote('next', state), anchor);
    else byId('learning-note').hidden = true;
  } else {
    byId('learning-note').hidden = true;
  }
}

function renderGuide() {
  const guide = flow(state, trace.route);
  const signature = JSON.stringify(guide);
  if (flowSignature === signature) return;
  flowSignature = signature;
  write('flow-title', guide.title);
  write('flow-summary', guide.summary);
  byId('flow-path').hidden = !guide.path.length;
  byId('flow-path').replaceChildren(...guide.path.map(stop => {
    const item = document.createElement('li');
    const name = document.createElement('strong');
    name.textContent = stop.name;
    const description = document.createElement('small');
    description.textContent = stop.detail;
    item.append(name, description);
    return item;
  }));
}

function renderDecision(planning) {
  const box = byId('decision-preview');
  box.hidden = !planning || !state.wave || !state.plan;
  if (box.hidden) return;
  const preview = placementPreview(state);
  box.dataset.reachable = String(preview.reachable);
  write('decision-title', preview.title);
  write('decision-detail', preview.detail);
}

function nameOf(id) {
  return id ? clips[id] ?? id : '';
}

function updateMotion() {
  const off = motionPaused || reducedMotion.matches;
  map.dataset.motion = off ? 'off' : 'on';
  document.documentElement.dataset.motion = map.dataset.motion;
  byId('motion-toggle').setAttribute('aria-pressed', String(off));
  byId('motion-toggle').disabled = reducedMotion.matches;
  write('motion-toggle', reducedMotion.matches ? 'Reduced motion on' : off ? 'Resume motion' : 'Pause motion');
  if (off) {
    signalFlight?.cancel();
    joArrival?.cancel();
    signal.hidden = true;
  }
}

function poseJo(pose) {
  if (jo.dataset.jo === pose) return;
  joFrames[joFrame].classList.remove('is-current');
  joFrame = 1 - joFrame;
  joFrames[joFrame].dataset.pose = pose;
  joFrames[joFrame].classList.add('is-current');
  jo.dataset.jo = pose;
}

function requestSource(route) {
  if (state.wave === 0) return jo;
  return byId(route.viewer === 'Luz' ? 'east-pier' : 'west-pier');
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
    segment(point(requestSource(trace.route)), point(relay), !reached);
    if (event.status === 'MISS' || event.status === 'origin unavailable') {
      segment(point(relay), point(byId('origin-node')), !reached);
    }
  }
}

function eventText(event) {
  const tower = `${locations[event.node]} (${event.node})`;
  if (event.status === 'HIT') return `${tower} had a saved copy and sent it back.`;
  if (event.status === 'MISS') return `${tower} fetched a copy from the library and sent it back.`;
  if (event.status === 'origin unavailable') return `${tower} had no copy and could not reach the library.`;
  if (event.status === 'invalid') return `${tower} sent the wrong video. The viewer tried the next route.`;
  return `${tower} could not be reached. The viewer tries the next listed tower if there is one.`;
}

function sendSignal(route, event) {
  const signature = JSON.stringify([route?.viewer, route?.clip, event]);
  if (signalSignature === signature) return;
  signalSignature = signature;
  signalFlight?.cancel();
  signal.hidden = true;
  const relay = relayButtons.find(button => button.dataset.relay === event?.node);
  if (!relay || map.dataset.motion === 'off') return;

  const viewer = point(requestSource(route));
  const tower = point(relay);
  const library = point(byId('origin-node'));
  const legs = [[viewer, tower]];
  if (event.status === 'MISS' || event.status === 'origin unavailable') legs.push([tower, library]);
  if (event.status === 'MISS') legs.push([library, tower]);
  if (route.served === event.node) legs.push([tower, viewer]);
  const frames = legs.flatMap(([from, to], index) => {
    const [x, y] = from;
    const [endX, endY] = to;
    const controlY = Math.min(y, endY) - 22;
    return Array.from({length: 9}, (_, sample) => {
      const progress = sample / 8;
      const left = x + (endX - x) * progress;
      const top = (1 - progress) ** 2 * y + 2 * progress * (1 - progress) * controlY + progress ** 2 * endY;
      const opacity = index === 0 && sample === 0 || index === legs.length - 1 && sample === 8 ? 0 : 1;
      return {transform: `translate3d(${left}px, ${top}px, 0)`, opacity};
    }).slice(index ? 1 : 0);
  });
  signal.dataset.delivered = String(Boolean(route.served));
  signal.hidden = false;
  signalFlight = signal.animate(frames, {duration: state.wave === 0 ? 380 * legs.length : 220 * legs.length});
  signalFlight.onfinish = () => { signal.hidden = true; };
}

function showTrace(route, step) {
  trace = {route, step};
  for (const button of relayButtons) delete button.dataset.route;
  if (!route) {
    drawRoute();
    sendSignal();
    return;
  }
  const event = route.path[step - 1];
  const current = relayButtons.find(button => button.dataset.relay === event?.node);
  if (current) current.dataset.route = route.served === event.node ? 'delivered' : 'attempted';
  write('event-count', `Event ${step} of ${route.path.length}`);
  const summary = event ? eventText(event) : 'The viewer sends a request.';
  const end = step === route.path.length;
  const outcome = end && !route.served ? ' Delivery failed.' : '';
  const play = state.wave === 0 && ['running', 'awaiting_replay'].includes(state.phase) ?
    (state.live.completed === 1 ? 'First play. ' : 'Second play. ') : '';
  write('route-trace', `${play}${route.viewer} · ${nameOf(route.clip)}. ${summary}${outcome}`);
  byId('route-prev').disabled = step <= 1;
  byId('step').disabled = end;
  drawRoute();
  sendSignal(route, event);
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
  showLesson(traceNote(trace.route, step), 'trace-lesson');
}

function playTrace() {
  const route = trace.route;
  if (!route) return;
  showLesson(traceNote(route, trace.step, 'replay'), 'trace-lesson');
  if (playbackTimer) return stopPlayback();
  signalSignature = '';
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
      button.textContent = nameOf(clip.id);
      return button;
    }));
    clipSignature = signature;
  }
  for (const button of tray.querySelectorAll('button')) {
    button.disabled = !planning || busy || !connected;
    button.setAttribute('aria-pressed', String(button.dataset.clip === selected));
  }
}

function renderBoard(planning, running, preparing, opening) {
  const live = state.live;
  const intro = state.wave === 0;
  for (const button of relayButtons) {
    const relay = button.dataset.relay;
    const offline = state.fault.relay === relay;
    const planned = state.plan?.relay === relay && planning;
    const eligible = state.legal.includes(relay);
    button.hidden = opening || (intro && !eligible);
    button.disabled = intro || !eligible || busy || !connected || !planning || !selected;
    button.dataset.offline = String(offline);
    button.dataset.planned = String(planned);
    button.dataset.eligible = String(!intro && eligible && planning && Boolean(selected));
    const clip = nameOf(planned ? state.plan.clip : state.slots[relay]);
    const status = offline ? (live?.ready ? 'Offline' : 'Out this wave') : planned ? 'Queued' : clip ? 'Copy ready' : 'Online';
    const slot = clip || (intro ? 'Empty storage' : 'No saved video');
    const health = intro ? clip ? 'Copy saved' : 'Holds one video' : status;
    const label = `${locations[relay]} (${relay})`;
    button.querySelector('span').textContent = label;
    button.querySelector('.slot').textContent = slot;
    button.querySelector('.health').textContent = health;
    button.setAttribute('aria-label', `${label}, ${slot}, ${health}`);
  }
  const originOffline = state.fault.origin && Boolean(live?.ready);
  const library = byId('origin-node');
  library.dataset.offline = String(originOffline);
  library.hidden = opening;
  write('origin', intro ? 'Original video' : originOffline ? 'Offline' : state.fault.origin ? 'Out this wave' : 'Online');
  write('map-hint', preparing ? 'Getting the towers ready' : running ? 'The crowd is trying to watch' : planning ?
    selected ? 'Choose a highlighted tower' : 'Choose a video first' : 'Recorded route');
  byId('map-hint').hidden = intro;
  byId('wave-live').hidden = intro || !running || preparing;
  if (!intro && running && !preparing) write('wave-live', `${live.completed} of ${live.total} handled`);
  const action = byId('viewer-action');
  const introFinished = intro && state.phase === 'complete';
  const readyForReplay = state.phase === 'awaiting_replay';
  action.hidden = opening || !intro || (!planning && !introFinished && !readyForReplay);
  action.disabled = busy || !connected;
  write('viewer-action', introFinished ? 'Help Dad watch' : readyForReplay ? 'Play it again' : 'Play Maya’s video');
}

function renderDemand() {
  const plan = state.phase === 'planning' ? state.plan : null;
  const forecast = state.demand.filter(group => group.id !== 'east-replay').map(group => {
    const item = document.createElement('li');
    item.className = 'demand-item';
    if (plan && group.path.includes(plan.relay)) {
      if (group.clip === plan.clip) item.dataset.affected = 'gain';
      if (group.clip === plan.replaces) item.dataset.affected = 'replace';
    }
    const label = document.createElement('span');
    label.textContent = `${group.region} Pier · ${nameOf(group.clip)}`;
    const route = document.createElement('span');
    route.textContent = `${group.count} viewers try ${group.path.map(relay => locations[relay]).join(', then ')}`;
    item.append(label, route);
    if (item.dataset.affected) {
      const effect = document.createElement('small');
      effect.textContent = item.dataset.affected === 'gain' ? 'Copy on this route' : 'This route loses its copy';
      item.append(effect);
    }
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
  const groups = outcomes(state.demand, result.routes);
  const east = groups.find(group => group.id === 'east-replay');
  const pierReached = east?.total > 0 && east.delivered === east.total;
  if (east) {
    const final = state.wave + 1 === state.wave_count;
    write('reply-speaker', final && pierReached ? 'Dad · East Pier' : 'Luz · East Pier');
    write('pier-reply', pierReply(east, final));
    const ordered = [east, ...groups.filter(group => group !== east)];
    byId('audience-outcomes').replaceChildren(...ordered.map(group => {
      const row = document.createElement('li');
      row.dataset.group = group.id;
      row.dataset.reached = String(group.total > 0 && group.delivered === group.total);
      const audience = document.createElement('span');
      audience.textContent = `${group.region} Pier · ${nameOf(group.clip)}`;
      const count = document.createElement('strong');
      count.textContent = `${group.delivered}/${group.total} played`;
      row.append(audience, count);
      return row;
    }));
  }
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
  write('consequence', 'With the library down, the video had to come from a tower the viewer could still reach.');
  const previous = state.previous;
  byId('comparison').hidden = !previous;
  if (previous) {
    const delta = result.delivered - previous.delivered;
    const changed = delta > 0 ? `${delta} more delivered` : delta < 0 ? `${-delta} fewer delivered` : 'Same number delivered';
    write('comparison', `${changed} on the same wave. Previous ${previous.delivered}/${previous.total} · now ${result.delivered}/${result.total}.`);
  }
  const finalWave = state.wave + 1 >= state.wave_count;
  byId('cdn-takeaway').hidden = !finalWave;
  byId('next').hidden = finalWave || !pierReached;
  byId('recovery-link').hidden = !finalWave;
  byId('recovery-link').classList.toggle('primary', pierReached);
  byId('retry').classList.toggle('primary', !pierReached);
  byId('routes').replaceChildren(...result.routes.map((route, index) => {
    const outcome = route.served ? `served by ${route.served}` : 'unavailable';
    return new Option(`${index + 1}. ${route.viewer} · ${nameOf(route.clip)} · ${outcome}`, String(index));
  }));
  if (result.routes.length) {
    const pierRequest = result.routes.findIndex(route => route.viewer === 'Luz');
    const index = Math.max(0, pierRequest);
    const route = result.routes[index];
    byId('routes').selectedIndex = index;
    if (state.wave > 0) showTrace(route, route.path.length);
    else {
      write('trip-total', `${result.origin} trip${result.origin === 1 ? '' : 's'} to the library across both plays`);
      for (const [index, id] of ['first-trip', 'second-trip'].entries()) {
        const trip = result.routes[index];
        byId(id).disabled = !trip;
        write(`${id}-path`, trip?.cache === 'MISS' ? 'Tower fetched from the library' :
          trip?.cache === 'HIT' ? 'Tower used its saved copy' : 'Video unavailable');
      }
      showIntroTrip(result.routes.length - 1);
    }
  }
  recordHarbor(state);
}

function showIntroTrip(index, replay = false) {
  const route = state.result?.routes[index];
  if (!route) return;
  byId('first-trip').setAttribute('aria-pressed', String(index === 0));
  byId('second-trip').setAttribute('aria-pressed', String(index === 1));
  if (replay) signalSignature = '';
  showTrace(route, route.path.length);
  showLesson(introTripNote(route, index), 'board-lesson');
  renderGuide();
}

function render(next) {
  const previous = state;
  const sameWave = state?.wave === next.wave;
  const priorPhase = state?.phase;
  const wasOpening = sameWave && map.dataset.story === 'opening';
  const previousJo = wasOpening && map.dataset.motion === 'on' ? jo.getBoundingClientRect() : null;
  state = next;
  if (!sameWave || !state.clips.some(clip => clip.id === selected)) selected = state.wave > 0 ? 'replay' : null;
  const planning = state.phase === 'planning';
  const running = state.phase === 'running';
  const awaitingReplay = state.phase === 'awaiting_replay';
  const preparing = running && !state.live?.ready;
  const complete = state.phase === 'complete';
  const failed = state.phase === 'error';
  const intro = state.wave === 0;
  const opening = intro && planning && !state.tower_built;
  const east = complete ? outcomes(state.demand, state.result.routes).find(group => group.id === 'east-replay') : null;
  byId('board').dataset.intro = String(intro);
  map.dataset.phase = state.phase;
  map.dataset.story = opening ? 'opening' : 'dispatch';
  map.dataset.weather = intro ? 'drizzle' : running && state.live?.ready ? 'squall' : complete ? 'clearing' : 'warning';
  poseJo(opening ? 'talking' : running ? 'waiting' : awaitingReplay ? 'celebrate' :
    complete ? (intro ? state.result.delivered : east?.total && east.delivered === east.total) ? 'celebrate' : 'worried' : 'listening');
  byId('west-pier').hidden = intro;
  byId('east-pier').hidden = intro;
  byId('opening-dialogue').hidden = !opening;
  byId('tower-site').hidden = !intro;
  byId('tower-pad').hidden = !opening;
  byId('tower-art').hidden = !intro || !state.tower_built;
  byId('story-start').disabled = busy || !connected;
  byId('replay-still').hidden = !intro || !(complete ? state.result.delivered : awaitingReplay && state.live.delivered);
  write('wave-count', `Scene ${state.wave + 1} of ${state.wave_count}`);
  renderChoices(planning);
  renderBoard(planning, running, preparing, opening);
  renderDemand();
  byId('choose').hidden = intro || (!planning && !running);
  byId('dispatch-actions').hidden = intro || (!running && (!planning || !state.plan));
  renderDecision(planning);
  byId('review').hidden = intro || !complete;
  byId('result-actions').hidden = intro || !complete;
  byId('routes-panel').hidden = intro || !complete;
  byId('intro-trips').hidden = !intro || !complete;
  byId('demand').parentElement.hidden = intro || complete;
  byId('recover').hidden = !failed;
  byId('clip-choice').hidden = running;
  write('action-title', running ? 'The crowd pressed play' : nameOf(selected));
  write('instruction', preparing ? 'Getting your video copies ready.' :
    running ? 'Follow a viewer’s route on the map.' : 'Pick a tower on the map to save this video.');
  byId('send').disabled = busy || !planning || !connected;
  byId('send').classList.toggle('primary', Boolean(state.plan) && !running);
  write('send', preparing ? 'Preparing…' : running ? 'Delivering…' : 'Try this plan');
  const plan = preparing || planning ? state.plan : null;
  byId('plan').hidden = !plan;
  byId('undo').hidden = !planning || !plan;
  byId('undo').disabled = busy || !connected;
  if (plan) {
    const clip = nameOf(plan.clip);
    const verb = running ? 'Saving' : 'Planned';
    const replace = plan.replaces ? ` Replaces ${nameOf(plan.replaces)}.` : '';
    const cost = plan.cost ? 'One trip to the library to save it.' : 'Already saved here.';
    write('plan', `${verb} ${clip} at ${locations[plan.relay]}.${replace} ${cost}`);
  }
  byId('route-trace').hidden = opening;
  if (complete) renderResult();
  else {
    resultSignature = '';
    stopPlayback();
    const route = running || awaitingReplay ? state.live?.route : null;
    showTrace(route, route?.path.length ?? 0);
    if (!route) {
      const message = failed ? 'The video request stopped.' : intro
        ? planning ? 'West Tower is empty. Press Play to see where Maya’s video comes from.' : 'Jo is waiting for Maya’s video…'
        : planning ? 'The crowd’s paths will appear here.' : 'Waiting for the first viewer to press play…';
      write('route-trace', message);
    }
  }
  for (const id of ['retry', 'next', 'recover', 'reset']) byId(id).disabled = busy || running || !connected;
  byId('reset').hidden = opening;
  showError(state.error || '');
  showStateLesson(previous);
  renderGuide();
  if (previousJo && !opening) {
    const position = jo.getBoundingClientRect();
    joArrival = jo.animate([
      {translate: `${previousJo.left - position.left}px ${previousJo.bottom - position.bottom}px`, scale: previousJo.width / position.width},
      {translate: '0px 0px', scale: 1},
    ], {duration: 520, easing: 'cubic-bezier(.16,.76,.24,1)'});
    joArrival.onfinish = drawRoute;
  }
  if (awaitingReplay && priorPhase === 'running') byId('viewer-action').focus();
  if (complete && priorPhase === 'running') byId('flow-title').focus();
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
    if (action === 'retry' && next.wave > 0) selected = 'replay';
    render(next);
    if (['next', 'retry', 'reset'].includes(action)) {
      const target = next.wave > 0 ? byId('flow-title') : byId(next.tower_built ? 'viewer-action' : 'story-start');
      target.focus();
    }
    if (action === 'stage') {
      showLesson(dashboardNote(action, state), 'board-lesson');
      byId('send').focus();
    }
    if (action === 'build') byId('viewer-action').focus();
    if (action === 'undo' || action === 'reset') {
      const anchor = state.wave === 0 ? 'board-lesson' : 'controls-lesson';
      showLesson(dashboardNote(action, state), anchor);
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
  showLesson(dashboardNote('pick', state, selected), 'controls-lesson');
});
for (const button of relayButtons) button.addEventListener('click', () =>
  act('stage', {clip: selected, relay: button.dataset.relay}));
byId('viewer-action').addEventListener('click', () => act(state.phase === 'complete' ? 'next' : 'run'));
byId('story-start').addEventListener('click', () => act('build', {relay:'A'}));
byId('first-trip').addEventListener('click', () => showIntroTrip(0, true));
byId('second-trip').addEventListener('click', () => showIntroTrip(1, true));
byId('motion-toggle').addEventListener('click', () => {
  motionPaused = !motionPaused;
  updateMotion();
  showLesson(dashboardNote('motion', state), 'options-lesson');
});
reducedMotion.addEventListener('change', updateMotion);
updateMotion();
for (const [id, action] of [['send', 'run'], ['undo', 'undo'], ['retry', 'retry'], ['recover', 'retry'], ['next', 'next'], ['reset', 'reset']]) {
  byId(id).addEventListener('click', () => act(action));
}
byId('routes').addEventListener('change', event => {
  stopPlayback();
  showTrace(state.result.routes[Number(event.target.value)], 1);
  showLesson(traceNote(trace.route, 1, 'pick'), 'trace-lesson');
});
byId('route-prev').addEventListener('click', () => seekTrace(trace.step - 1));
byId('step').addEventListener('click', () => seekTrace(trace.step + 1));
byId('replay').addEventListener('click', playTrace);
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && state?.phase === 'planning' && state.plan) act('undo');
});
new ResizeObserver(drawRoute).observe(map);
poll();

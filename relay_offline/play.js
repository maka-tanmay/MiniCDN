import {recordHarbor} from './shift.js';
import {allPlayed, clips, locations, outcomes, viewerName} from './play-story.js';
import {dashboardNote, deliveryNote, introTripNote, traceNote} from './play-lessons.js';
import {flow} from './play-flow.js';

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
let signalSignature = '';
let watchSource;
const jo = byId('viewer-node');
const joFrames = [...jo.querySelectorAll('.jo-frame')];
let joFrame = 0;

function write(id, value) {
  const node = byId(id);
  if (node.textContent !== String(value)) node.textContent = value;
}

function showLesson(lesson) {
  for (const [field, value] of Object.entries(lesson)) write(`learning-${field}`, value);
}

function showStateLesson(previous) {
  const {phase, wave, live, plan, tower_built: built} = state;
  if (previous?.wave === wave && previous.phase === phase && previous.live?.ready === live?.ready &&
      previous.tower_built === built && (wave > 0 || previous.live?.completed === live?.completed)) return;
  if (['running', 'awaiting_replay', 'complete'].includes(phase)) {
    showLesson(deliveryNote(state));
  } else if (phase === 'planning') {
    if (wave === 0 && built) showLesson(dashboardNote('build', state));
    else if (plan) showLesson(dashboardNote('stage', state));
    else if (state.previous) showLesson(dashboardNote('retry', state));
    else if (wave > 0) showLesson(dashboardNote('next', state));
  }
}

function renderGuide(groups = []) {
  const guide = flow(state, trace.route, selected, groups, watchSource);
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
  return byId(route.viewer === 'Luz' ? 'east-pier' : 'west-pier');
}

function showError(message) {
  write('error', message);
  byId('error').hidden = !message;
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

  const previousPlay = state?.phase === 'awaiting_replay';
  function segment(from, to, warning, forecast = false) {
    const [x, y] = from;
    const [endX, endY] = to;
    const midX = (x + endX) / 2;
    const bend = forecast && Math.abs(x - endX) < 70 ? -44 : 0;
    ctx.setLineDash(forecast || previousPlay ? [5, 5] : warning ? [6, 6] : []);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(midX + bend, Math.min(y, endY) - 22, endX, endY);
    if (forecast) {
      ctx.strokeStyle = '#09171b';
      ctx.lineWidth = 6;
      ctx.stroke();
    }
    ctx.strokeStyle = previousPlay ? '#a8bdb5' : warning ? '#ffbe76' : '#bcf2c4';
    ctx.lineWidth = forecast ? 3 : 2.5;
    ctx.stroke();
  }

  if (!trace.route) {
    if (state?.phase !== 'planning' || state.wave === 0) return;
    const groups = state.demand.filter(group =>
      group.id === 'east-replay' || (state.wave === 2 && group.id === 'west-replay'));
    for (const group of groups) {
      const pier = byId(group.region === 'East' ? 'east-pier' : 'west-pier');
      for (const relay of group.path) {
        const tower = relayButtons.find(button => button.dataset.relay === relay);
        segment(point(pier), point(tower), relay === state.fault.relay, true);
      }
    }
    return;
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
  if (state.wave > 0) {
    byId('origin-node').hidden = !route?.path.slice(0, step).some(event => event.status === 'origin unavailable');
  }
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
  write('route-trace', `${play}${viewerName(route.viewer)} · ${nameOf(route.clip)}. ${summary}${outcome}`);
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
  showLesson(traceNote(trace.route, step));
}

function playTrace() {
  const route = trace.route;
  if (!route) return;
  showLesson(traceNote(route, trace.step, 'replay'));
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

function renderBoard(planning, opening) {
  const live = state.live;
  const intro = state.wave === 0;
  const watching = state.phase === 'awaiting_replay';
  const watchingReplay = intro && state.phase === 'running' && state.live?.completed === 1;
  for (const button of relayButtons) {
    const relay = button.dataset.relay;
    const offline = state.fault.relay === relay;
    const planned = state.plan?.relay === relay && planning;
    const eligible = state.legal.includes(relay);
    const canWatch = watching && relay === 'A';
    const canPlace = !intro && eligible && planning && Boolean(selected);
    button.hidden = opening || (intro && !eligible);
    button.disabled = busy || !connected || (!canWatch && !canPlace);
    button.dataset.offline = String(offline);
    button.dataset.planned = String(planned);
    button.dataset.watch = String(watchingReplay && relay === 'A' && watchSource === 'tower');
    button.dataset.eligible = String(canWatch || canPlace);
    if (canWatch) button.removeAttribute('aria-pressed');
    else button.setAttribute('aria-pressed', String(planned));
    const stored = state.slots[relay];
    const clip = nameOf(planned ? state.plan.clip : stored);
    button.querySelector('.tower-copy').hidden = offline || stored !== 'replay';
    const status = offline ? (live?.ready ? 'Offline' : 'Going down') :
      planned && state.plan.cost ? 'Copy planned' : clip || 'Empty';
    const label = locations[relay];
    button.querySelector('span').textContent = label;
    button.querySelector('.slot').textContent = status;
    button.setAttribute('aria-label', canWatch ? `Watch ${label} for Jo’s replay` : `${label}, ${status}`);
  }
  const originOffline = state.fault.origin && Boolean(live?.ready);
  const library = byId('origin-node');
  library.dataset.offline = String(originOffline);
  library.dataset.outage = String(state.fault.origin);
  library.dataset.watch = String(watchingReplay && watchSource === 'library');
  if (intro) library.hidden = opening;
  byId('origin-label').hidden = watching;
  byId('origin').hidden = watching;
  write('origin', originOffline ? 'Offline' : state.fault.origin ? 'Going down' : 'Original video');
  const libraryChoice = byId('guess-library');
  libraryChoice.hidden = !watching;
  libraryChoice.disabled = busy || !connected;
  const action = byId('viewer-action');
  const introFinished = intro && state.phase === 'complete';
  const phone = byId(introFinished ? 'dad-phone' : 'jo-phone');
  if (action.parentElement !== phone) phone.append(action);
  action.hidden = opening || !intro || (!planning && !introFinished);
  action.disabled = busy || !connected;
  write('viewer-action', introFinished ? 'Help Dad watch' : 'Play with Jo');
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

function renderResult(groups, east, west, finalWave) {
  const result = state.result;
  const signature = JSON.stringify({wave: state.wave, result});
  if (resultSignature === signature) return;
  resultSignature = signature;
  stopPlayback();
  write('result-title', `${result.delivered} of ${result.total} delivered`);
  if (east) {
    const ordered = [east, ...groups.filter(group => group !== east)];
    byId('audience-outcomes').replaceChildren(...ordered.map(group => {
      const row = document.createElement('li');
      row.dataset.group = group.id;
      row.dataset.reached = String(allPlayed(group));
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
  const previous = state.previous;
  byId('comparison').hidden = !previous;
  if (previous) {
    const delta = result.delivered - previous.delivered;
    const changed = delta > 0 ? `${delta} more delivered` : delta < 0 ? `${-delta} fewer delivered` : 'Same number delivered';
    write('comparison', `${changed} on the same wave. Previous ${previous.delivered}/${previous.total} · now ${result.delivered}/${result.total}.`);
  }
  const sceneWon = allPlayed(east) && (!finalWave || allPlayed(west));
  byId('next').hidden = finalWave || !sceneWon;
  byId('recovery-link').hidden = !finalWave || !sceneWon;
  byId('retry').hidden = sceneWon;
  byId('try-again').hidden = !sceneWon;
  byId('routes').replaceChildren(...result.routes.map((route, index) => {
    const outcome = route.served ? `served by ${route.served}` : 'unavailable';
    return new Option(`${index + 1}. ${viewerName(route.viewer)} · ${nameOf(route.clip)} · ${outcome}`, String(index));
  }));
  if (result.routes.length) {
    const featuredPier = finalWave && allPlayed(east) ? west : east;
    const pierRequest = result.routes.findIndex(route => route.viewer === featuredPier?.viewer && route.clip === featuredPier?.clip);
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
  showLesson(introTripNote(route, index));
  renderGuide();
}

function render(next) {
  const previous = state;
  const sameWave = state?.wave === next.wave;
  const priorPhase = state?.phase;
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
  if (opening) watchSource = undefined;
  const groups = complete ? outcomes(state.demand, state.result.routes) : [];
  const east = groups.find(group => group.id === 'east-replay');
  const west = groups.find(group => group.id === 'west-replay');
  const finalWave = state.wave + 1 === state.wave_count;
  byId('board').dataset.intro = String(intro);
  byId('scene-guide').hidden = opening;
  byId('wave-count').hidden = opening;
  map.dataset.phase = state.phase;
  map.dataset.story = opening ? 'opening' : 'dispatch';
  map.dataset.weather = intro ? 'drizzle' : running && state.live?.ready ? 'squall' : complete ? 'clearing' : 'warning';
  poseJo(opening ? 'talking' : running ? 'waiting' : awaitingReplay ? 'celebrate' :
    complete ? (intro ? state.result.delivered : allPlayed(east) && (!finalWave || allPlayed(west))) ? 'celebrate' : 'worried' : 'listening');
  write('dad-status', allPlayed(east) ? 'Watching' :
    east?.total ? 'Video unavailable' : finalWave && state.slots.C === 'replay' ? 'Copy ready at East Tower' : 'Waiting for the video');
  byId('east-pier').dataset.watching = String(allPlayed(east));
  byId('west-status').hidden = !finalWave;
  write('west-status', allPlayed(west) ? 'Watching' : west?.total ? 'Video unavailable' : 'Waiting for the video');
  byId('west-pier').dataset.watching = String(allPlayed(west) && finalWave);
  byId('opening-dialogue').hidden = !opening;
  byId('tower-pad').hidden = !opening;
  byId('tower-art').hidden = !state.tower_built;
  byId('story-start').disabled = busy || !connected;
  byId('spare-copy').hidden = intro || !planning || Boolean(state.plan) || selected !== 'replay';
  write('wave-count', `Scene ${state.wave + 1} of ${state.wave_count}`);
  renderChoices(planning);
  renderBoard(planning, opening);
  renderDemand();
  byId('choose').hidden = intro || (!planning && !running);
  byId('dispatch-actions').hidden = intro || !planning || !state.plan;
  byId('review').hidden = intro || !complete;
  byId('result-actions').hidden = intro || !complete;
  byId('routes-panel').hidden = intro || !complete;
  byId('intro-trips').hidden = !intro || !complete;
  byId('demand').parentElement.hidden = intro || complete;
  byId('recover').hidden = !failed;
  byId('clip-choice').hidden = running;
  write('action-title', running ? 'The crowd pressed play' : nameOf(selected));
  byId('send').disabled = busy || !planning || !connected;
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
  if (complete) renderResult(groups, east, west, finalWave);
  else {
    resultSignature = '';
    stopPlayback();
    const replayIsLoading = intro && running && state.live?.completed === 1;
    const route = !replayIsLoading && (running || awaitingReplay) ? state.live?.route : null;
    showTrace(route, route?.path.length ?? 0);
    if (!route) {
      const message = failed ? 'The video request stopped.' : intro
        ? planning ? 'West Tower is empty. Press Play to see where Maya’s video comes from.' : 'Jo is waiting for Maya’s video…'
        : planning ? 'The crowd’s paths will appear here.' : 'Waiting for the first viewer to press play…';
      write('route-trace', message);
    }
  }
  for (const id of ['retry', 'try-again', 'next', 'recover', 'reset']) byId(id).disabled = busy || running || !connected;
  byId('reset').hidden = opening;
  showError(state.error || '');
  showStateLesson(previous);
  renderGuide(groups);
  if (awaitingReplay && priorPhase === 'running') byId('flow-title').focus();
  if ((complete || failed) && priorPhase === 'running') byId(intro && complete ? 'viewer-action' : 'flow-title').focus();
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
    if (action === 'reset' || action === 'retry') watchSource = undefined;
    render(next);
    if (['next', 'retry', 'reset'].includes(action)) {
      byId('technical-panel').open = false;
      byId('play-menu').open = false;
      const target = next.wave > 0 ? byId('flow-title') : byId(next.tower_built ? 'viewer-action' : 'story-start');
      target.focus();
    }
    if (action === 'stage') {
      showLesson(dashboardNote(action, state));
      byId('send').focus();
    }
    if (action === 'build') byId('viewer-action').focus();
    if (action === 'undo' || action === 'reset') showLesson(dashboardNote(action, state));
    if (action === 'undo' && state.wave > 0) byId('flow-title').focus();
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
  showLesson(dashboardNote('pick', state, selected));
  byId('technical-panel').open = false;
  byId('flow-title').focus();
});
function watchReplay(source) {
  if (state?.phase !== 'awaiting_replay' || busy || !connected) return;
  watchSource = source;
  act('run');
}

for (const button of relayButtons) {
  button.addEventListener('click', () => {
    if (state.phase === 'awaiting_replay') watchReplay('tower');
    else act('stage', {clip: selected, relay: button.dataset.relay});
  });
}
byId('guess-library').addEventListener('click', () => watchReplay('library'));
byId('viewer-action').addEventListener('click', () => act(state.phase === 'complete' ? 'next' : 'run'));
byId('story-start').addEventListener('click', () => act('build', {relay:'A'}));
byId('first-trip').addEventListener('click', () => showIntroTrip(0, true));
byId('second-trip').addEventListener('click', () => showIntroTrip(1, true));
byId('motion-toggle').addEventListener('click', () => {
  motionPaused = !motionPaused;
  updateMotion();
  showLesson(dashboardNote('motion', state));
});
reducedMotion.addEventListener('change', updateMotion);
updateMotion();
for (const [id, action] of [['send', 'run'], ['undo', 'undo'], ['retry', 'retry'], ['try-again', 'retry'], ['recover', 'retry'], ['next', 'next'], ['reset', 'reset']]) {
  byId(id).addEventListener('click', () => act(action));
}
byId('routes').addEventListener('change', event => {
  stopPlayback();
  showTrace(state.result.routes[Number(event.target.value)], 1);
  showLesson(traceNote(trace.route, 1, 'pick'));
});
byId('route-prev').addEventListener('click', () => seekTrace(trace.step - 1));
byId('step').addEventListener('click', () => seekTrace(trace.step + 1));
byId('replay').addEventListener('click', playTrace);
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && state?.phase === 'planning' && state.plan) act('undo');
});
new ResizeObserver(drawRoute).observe(map);
poll();

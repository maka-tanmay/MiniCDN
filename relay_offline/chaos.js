'use strict';
const names = {crash: 'Crash & restart', flaky: 'Delay & loss', partition: 'Partition & heal', overlap: 'Origin + relay outage'};
const phaseNames = {idle: 'Ready to dispatch', starting: 'Starting network', baseline: 'Measuring baseline', fault: 'Fault active', recovery: 'Measuring recovery', complete: 'Run complete', error: 'Run failed'};
const faultMessages = {
  overlap: 'Relay B and the origin are offline. Relays A and C can serve only clips they already hold.',
  crash: 'Relay B’s process is down. Viewers retry through Relays A and C.',
  flaky: 'Connections to Relay B are delayed or dropped. Viewers retry after a drop.',
  partition: 'Relay B can serve cached clips. Cold clips probe the blocked origin link and retry through another relay.',
};
const phases = ['baseline', 'fault', 'recovery'];
const byId = id => document.getElementById(id);
let pending = false;
let active = false;
let disconnected = true;
let polling = false;
let actionNumber = 0;
const overlapRuns = new Map();
const total = (samples, key) => samples.reduce((sum, sample) => sum + (Number(sample[key]) || 0), 0);
const number = value => Math.round(value).toLocaleString();
function setText(id, text) {
  const element = byId(id);
  if (element.textContent !== text) element.textContent = text;
}
function notice(message) {
  setText('notice', message);
  byId('notice').hidden = !message;
}
function render(state) {
  const {samples, phase, scenario} = state;
  active = !['idle', 'complete', 'error'].includes(state.phase);
  setText('status', phaseNames[phase]);
  setText('scenario', names[scenario] || 'Awaiting dispatch');
  document.querySelectorAll('[data-scenario]').forEach(button => {
    button.disabled = pending || active;
    button.setAttribute('aria-pressed', String(button.dataset.scenario === scenario));
  });
  byId('protect').disabled = pending || active;
  const overlap = scenario === 'overlap';
  byId('overlap-evidence').hidden = !overlap;
  if (overlap) {
    const group = samples.filter(sample => sample.phase === 'fault');
    for (const kind of ['warm', 'cold']) {
      const served = total(group, `${kind}_delivered`);
      const attempted = served + total(group, `${kind}_errors`);
      setText(`${kind}-ratio`, attempted ? `${number(served)} / ${number(attempted)} (${Math.round(served / attempted * 100)}%)` : 'Awaiting fault samples');
    }
    setText('reserve-state', state.protect ? 'Reserve copies on' : 'Reserve copies off');
    if (phase === 'complete') {
      const {fault} = state.result;
      const mode = state.protect ? 'on' : 'off';
      overlapRuns.set(mode, fault);
      for (const kind of ['warm', 'cold']) {
        const served = fault[`${kind}_delivered`];
        setText(`${mode}-${kind}`, `${served} / ${served + fault[`${kind}_errors`]}`);
      }
      setText(`${mode}-prep`, number(state.reserve_origin));
      if (overlapRuns.size === 2) {
        const addedDeliveries = overlapRuns.get('on').warm_delivered - overlapRuns.get('off').warm_delivered;
        setText('comparison-note', `Reserve copies served ${addedDeliveries} additional warmed requests. Extra prep counts origin requests to stage the copies.`);
      }
    }
  }
  const latest = samples.at(-1);
  const current = latest && (latest.phase === phase || phase === 'complete') ? latest : null;
  const fault = phase === 'fault' ? scenario : '';
  byId('world').dataset.fault = fault;
  byId('world').toggleAttribute('data-rerouting', Boolean(current?.failovers));
  setText('relay-state', ['crash', 'overlap'].includes(fault) ? 'Offline' : current ? `${current.relay_b} delivered` : '—');
  setText('origin-state', fault === 'overlap' ? 'Offline' : current ? `${current.origin} requests` : '—');
  setText('backup-state', current ? `${current.failovers} rerouted` : '—');
  const captions = {
    idle: 'Select a fault to begin a measured run.',
    starting: 'Starting the origin and three real relays.',
    baseline: 'Measuring traffic while all relays and links are healthy.',
    fault: faultMessages[scenario],
    recovery: 'The fault is gone. Checking that Relay B serves traffic again and origin load settles.',
    complete: 'Final sample shown. Choose another fault to compare.',
    error: 'This run ended before the recovery check completed.',
  };
  setText('world-caption', captions[phase]);
  for (const key of ['delivered', 'errors', 'failovers', 'origin']) {
    setText(key, samples.length ? number(total(samples, key)) : '—');
  }
  setText('p95', latest ? `${number(latest.p95_ms)} ms` : '—');
  document.querySelectorAll('.phases li').forEach(element => {
    element.removeAttribute('aria-current');
    if (element.dataset.phase === phase) element.setAttribute('aria-current', 'step');
    element.classList.toggle('done', samples.some(sample => sample.phase === element.dataset.phase) && phase !== element.dataset.phase);
  });
  const chart = byId('chart');
  chart.replaceChildren();
  const maximum = Math.max(0, ...samples.map(sample => sample.origin));
  for (const sample of samples) {
    const bar = document.createElement('span');
    bar.className = 'bar';
    bar.dataset.phase = sample.phase;
    bar.style.setProperty('--height', `${Math.max(2, sample.origin / Math.max(1, maximum) * 100)}%`);
    bar.title = sample.origin_online === false ? `${sample.phase}, sample ${sample.second}: origin offline` : `${sample.phase}, sample ${sample.second}: ${sample.origin} origin requests`;
    chart.append(bar);
  }
  chart.setAttribute('aria-label', samples.length ? `${samples.length} measured samples. Peak ${maximum} origin requests per sample. Phase totals are in the table below.` : 'No samples yet');
  const body = byId('evidence');
  body.replaceChildren();
  for (const stage of phases) {
    const group = samples.filter(sample => sample.phase === stage);
    const row = document.createElement('tr');
    const label = document.createElement('th');
    label.scope = 'row';
    label.textContent = stage.charAt(0).toUpperCase() + stage.slice(1);
    row.append(label);
    const faults = ['delayed', 'dropped', 'blocked'].flatMap(key => {
      const count = total(group, key);
      return count ? [`${number(count)} ${key}`] : [];
    });
    if (scenario === 'overlap' && stage === 'fault' && group.length) faults.push('Origin + Relay B stopped');
    if (scenario === 'crash' && stage === 'fault' && group.length) faults.push('Process stopped');
    const values = ['delivered', 'errors', 'failovers', 'relay_b', 'origin'].map(key => group.length ? number(total(group, key)) : '—');
    values.push(group.length ? `${number(Math.max(...group.map(sample => sample.p95_ms)))} ms` : '—', faults.join(' · ') || '—');
    for (const value of values) {
      const cell = document.createElement('td');
      cell.textContent = value;
      row.append(cell);
    }
    body.append(row);
  }
  let outcome = active ? 'Measuring…' : 'Waiting for a run';
  let verdict = '';
  if (phase === 'complete') {
    verdict = state.result.stable ? 'pass' : 'fail';
    outcome = state.result.stable ? 'Recovery checks passed' : 'Recovery checks failed';
  } else if (phase === 'error') {
    outcome = 'Run interrupted';
  }
  setText('outcome', outcome);
  byId('outcome').dataset.verdict = verdict;
  notice(state.error || '');
}
async function request(options) {
  const response = await fetch('/api/chaos', {...options, signal: AbortSignal.timeout(6000)});
  const state = await response.json();
  if (!response.ok) throw new Error(state.error || `Server returned ${response.status}`);
  return state;
}
async function poll() {
  if (polling || pending) return;
  polling = true;
  const started = actionNumber;
  try {
    const state = await request();
    if (started !== actionNumber) return;
    render(state);
    disconnected = false;
  } catch (error) {
    if (started !== actionNumber) return;
    disconnected = true;
    byId('status').textContent = 'Connection lost';
    notice('Unable to reach the local lab. Reconnecting automatically…');
    document.querySelectorAll('[data-scenario]').forEach(button => button.disabled = true);
  } finally {
    polling = false;
  }
}
for (const button of document.querySelectorAll('[data-scenario]')) {
  button.addEventListener('click', async () => {
    if (pending || active || disconnected) return;
    actionNumber += 1;
    pending = true;
    document.querySelectorAll('[data-scenario]').forEach(control => control.disabled = true);
    byId('protect').disabled = true;
    notice('');
    byId('status').textContent = 'Dispatching…';
    try {
      const state = await request({method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({scenario: button.dataset.scenario, ...(button.dataset.scenario === 'overlap' ? {protect: byId('protect').checked} : {})})});
      pending = false;
      render(state);
    } catch (error) {
      pending = false;
      await poll();
      notice(`${error.message}. Check the current run before trying again.`);
    }
  });
}
poll();
setInterval(poll, 750);

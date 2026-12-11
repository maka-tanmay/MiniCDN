import {loadTrials, recordTrial} from './shift.js';
const names = {crash: 'Crash & restart', flaky: 'Delay & loss', partition: 'Partition & heal', overlap: 'Origin + relay outage'};
const phaseNames = {idle: 'Ready to dispatch', starting: 'Starting network', baseline: 'Measuring baseline', fault: 'Fault active', recovery: 'Measuring recovery', complete: 'Run complete', error: 'Run failed'};
const faultMessages = {
  overlap: 'Relay B and the origin are offline. Relays A and C can serve only clips they already hold.',
  crash: 'Relay B’s process is down. Viewers retry through Relays A and C.',
  flaky: 'Connections to Relay B are delayed or dropped. Viewers retry after a drop.',
  partition: 'Relay B can serve cached clips. Cold clips probe the blocked origin link and retry through another relay.',
};
const toolPrompts = {
  crash: 'Watch where requests go when Relay B goes offline.',
  flaky: 'Watch whether a slow or dropped connection changes the route.',
  partition: 'Can Relay B serve a replay when it cannot reach the origin?',
  overlap: 'Choose whether to stage reserve copies, then see which clips survive the outage.',
};
const phases = ['baseline', 'fault', 'recovery'];
const byId = id => document.getElementById(id);
let pending = false;
let active = false;
let disconnected = true;
let polling = false;
let actionNumber = 0;
let trials = loadTrials();
let observed;
const requestedDrill = new URLSearchParams(location.search).get('drill');
const guidedRecovery = location.hash === '#recovery-demo';
let selected = guidedRecovery ? 'overlap' : Object.hasOwn(names, requestedDrill) ? requestedDrill : 'crash';
let savedRun = null;
if (guidedRecovery) {
  document.body.dataset.guidedRecovery = 'true';
  byId('recovery-guide').hidden = false;
  const drawer = byId('tool-drawer');
  drawer.open = false;
  drawer.querySelector('summary').textContent = 'Details and other tests';
  const controls = drawer.querySelector('.controls');
  for (const selector of ['.recovery-steps', '.phases', '.metrics', '.chart-wrap', '#overlap-evidence', '.evidence']) {
    drawer.insertBefore(document.querySelector(selector), controls);
  }
  byId('world').insertBefore(byId('notice'), byId('launch-drill'));
  byId('protect').checked = true;
  setText('page-title', 'Test the harbor’s backup plan');
  setText('play-link', 'Back to harbor');
  setText('relay-label', 'Central Tower');
  setText('library-label', 'Video library');
  setText('backup-label', 'West & East Towers');
  byId('page-premise').hidden = true;
}
function selectTool(scenario) {
  selected = scenario;
  document.querySelectorAll('[data-scenario]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.scenario === selected)));
  byId('world').dataset.selected = selected;
  byId('reserve-choice').hidden = selected !== 'overlap';
  setText('launch-drill', active ? phaseNames[observed.phase]
    : guidedRecovery && selected === 'overlap' ? 'Try the outage' : `Run ${names[selected]}`);
  const preview = !active && (observed?.phase !== 'complete' || observed.scenario !== selected);
  byId('world').toggleAttribute('data-preview', preview);
  setText('map-sample', preview ? 'Planned fault' : 'Latest sample');
  if (preview) {
    setText('scenario', guidedRecovery && selected === 'overlap' ? 'Library and tower' : names[selected]);
    setText('world-caption', guidedRecovery && selected === 'overlap'
      ? 'Will the saved videos keep playing while the library is down?' : toolPrompts[selected]);
    setText('relay-state', '—');
    setText('origin-state', '—');
    setText('backup-state', '—');
    byId('world').removeAttribute('data-rerouting');
  }
}
function renderRecoveryGuide(state) {
  if (!guidedRecovery) return;
  delete byId('recovery-summary').dataset.verdict;
  const overlap = state.scenario === 'overlap';
  for (const step of document.querySelectorAll('.recovery-steps li')) {
    const phase = step.dataset.step;
    const measured = overlap && state.samples.some(sample => sample.phase === phase);
    let status = overlap && state.phase === phase ? 'Observing' : measured ? 'Observed' : 'Waiting';
    if (phase === 'recovery' && state.phase === 'complete' && overlap) {
      status = state.result?.stable === true ? 'Recovered' : 'Check failed';
    }
    if (phase === 'recovery' && state.phase === 'error' && overlap) status = 'Interrupted';
    step.dataset.state = status.toLowerCase().replaceAll(' ', '-');
    step.toggleAttribute('aria-current', status === 'Observing');
    if (status === 'Observing') step.setAttribute('aria-current', 'step');
    const label = step.querySelector('.recovery-step-state');
    if (label.textContent !== status) label.textContent = status;
  }
  let summary = byId('protect').checked ? 'The other towers will start with backup copies.' : 'The other towers will start without backup copies.';
  if (active && !overlap) {
    summary = 'Another test is running. You can follow it in Details and other tests.';
  } else if (overlap) {
    const messages = {
      starting: 'Preparing a fresh test with its own video copies.',
      baseline: 'First, checking that the videos arrive with every tower online.',
      fault: 'The library and Central Tower are down. Saved videos can come from the other towers. Videos they do not hold may fail to arrive.',
      recovery: 'Both servers are back. Checking that videos arrive again and traffic settles.',
      error: 'The test stopped early. Recovery has not been verified. Try again when ready.',
    };
    summary = messages[state.phase] || summary;
    if (state.phase === 'complete' && state.result) {
      const {fault, recovery, stable} = state.result;
      const warmTotal = fault.warm_delivered + fault.warm_errors;
      const coldTotal = fault.cold_delivered + fault.cold_errors;
      const recoveryTotal = recovery.delivered + recovery.errors;
      const counts = `During the outage, saved videos arrived on ${fault.warm_delivered} of ${warmTotal} requests. New videos arrived on ${fault.cold_delivered} of ${coldTotal}. After restart, ${recovery.delivered} of ${recoveryTotal} requests succeeded.`;
      summary = stable === true
        ? `The harbor recovered. ${counts} Both final checks found the servers online, every video arriving and no extra trips to the library.`
        : `Recovery was not verified. ${counts} The final checks did not confirm stable traffic.`;
      byId('recovery-summary').dataset.verdict = stable === true ? 'pass' : 'fail';
    }
  }
  setText('recovery-summary', summary);
}
function renderComparison() {
  for (const [mode, key] of [['on', 'overlapOn'], ['off', 'overlapOff']]) {
    const trial = trials[key];
    if (!trial) continue;
    for (const kind of ['warm', 'cold']) {
      const served = trial.fault[`${kind}_delivered`];
      setText(`${mode}-${kind}`, `${served} / ${served + trial.fault[`${kind}_errors`]}`);
    }
    setText(`${mode}-prep`, number(trial.reserve_origin || 0));
  }
  if (trials.overlapOn && trials.overlapOff) {
    const added = trials.overlapOn.fault.warm_delivered - trials.overlapOff.fault.warm_delivered;
    setText('comparison-note', `Reserve copies served ${added} additional warmed requests. Extra prep counts origin requests to stage the copies.`);
  }
}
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
  observed = state;
  const {samples, phase, scenario} = state;
  active = !['idle', 'complete', 'error'].includes(state.phase);
  renderRecoveryGuide(state);
  if (active && names[scenario]) selected = scenario;
  setText('status', phaseNames[phase]);
  setText('scenario', guidedRecovery && scenario === 'overlap' ? 'Library and tower' : names[scenario] || 'Awaiting dispatch');
  document.querySelectorAll('[data-scenario]').forEach(button => {
    button.disabled = pending || active;
    button.setAttribute('aria-pressed', String(button.dataset.scenario === selected));
  });
  byId('protect').disabled = pending || active;
  byId('launch-drill').disabled = pending || active;
  byId('dispatch-result').hidden = phase !== 'complete';
  if (phase === 'complete' && state.result) {
    const signature = JSON.stringify({scenario, protect: state.protect, result: state.result});
    if (signature !== savedRun) {
      trials = recordTrial(state);
      savedRun = signature;
    }
  }
  renderComparison();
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
  }
  const missingComparison = phase === 'complete' && overlap && !(trials.overlapOff?.stable && trials.overlapOn?.stable);
  const compareOther = byId('compare-other');
  compareOther.hidden = !missingComparison;
  compareOther.dataset.stage = trials.overlapOff?.stable ? 'on' : 'off';
  setText('compare-other', `Try reserves ${compareOther.dataset.stage}`);
  const latest = samples.at(-1);
  const current = latest && (latest.phase === phase || phase === 'complete') ? latest : null;
  const fault = phase === 'fault' ? scenario : '';
  byId('world').dataset.fault = fault;
  byId('world').toggleAttribute('data-rerouting', Boolean(current?.failovers));
  setText('relay-state', ['crash', 'overlap'].includes(fault) ? 'Offline' : current ? `${current.relay_b} delivered` : '—');
  setText('origin-state', fault === 'overlap' ? 'Offline' : current ? `${current.origin} requests` : '—');
  setText('backup-state', current ? `${current.failovers} rerouted` : '—');
  const captions = {
    idle: toolPrompts[selected],
    starting: 'Starting the origin and three real relays.',
    baseline: 'Measuring traffic while all relays and links are healthy.',
    fault: faultMessages[scenario],
    recovery: 'The fault is gone. Checking that Relay B serves traffic again and origin load settles.',
    complete: 'Final sample shown. Change your setup and run again to compare.',
    error: 'This run ended before the recovery check completed.',
  };
  setText('world-caption', guidedRecovery && overlap ? {
    starting: 'Preparing the library and three towers.',
    baseline: 'The library and every tower are online.',
    fault: 'A tower can send a saved video while the library is offline.',
    recovery: 'Central Tower is sending videos again.',
    complete: state.result?.stable === true ? 'Backup copies kept saved videos available. The final checks confirmed recovery.' : 'The recovery checks did not pass.',
    error: 'Check the message below before trying again.',
  }[phase] || captions[phase] : captions[phase]);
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
    verdict = state.result?.stable === true ? 'pass' : 'fail';
    outcome = state.result?.stable === true ? 'Recovery checks passed' : 'Recovery checks failed';
  } else if (phase === 'error') {
    outcome = 'Run interrupted';
  }
  setText('outcome', outcome);
  byId('outcome').dataset.verdict = verdict;
  notice(state.error || '');
  selectTool(selected);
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
    byId('launch-drill').disabled = true;
    notice('Unable to reach the local lab. Reconnecting automatically…');
    document.querySelectorAll('[data-scenario]').forEach(button => button.disabled = true);
  } finally {
    polling = false;
  }
}
for (const button of document.querySelectorAll('[data-scenario]')) {
  button.addEventListener('click', () => {
    selected = button.dataset.scenario;
    render(observed);
  });
}
byId('compare-other').addEventListener('click', event => {
  selectTool('overlap');
  byId('protect').checked = event.currentTarget.dataset.stage === 'on';
  byId('launch-drill').focus();
});
byId('launch-drill').addEventListener('click', async () => {
  if (pending || active || disconnected) return;
  actionNumber += 1;
  pending = true;
  document.querySelectorAll('[data-scenario]').forEach(control => control.disabled = true);
  byId('protect').disabled = true;
  byId('launch-drill').disabled = true;
  notice('');
  byId('status').textContent = 'Dispatching…';
  const payload = {scenario: selected};
  if (selected === 'overlap') payload.protect = byId('protect').checked;
  try {
    const state = await request({method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload)});
    pending = false;
    render(state);
  } catch (error) {
    pending = false;
    await poll();
    notice(`${error.message}. Check the current run before trying again.`);
  }
});
selectTool(selected);
renderComparison();
poll();
setInterval(poll, 750);

import {loadCampaign, loadHarbor, loadTrials} from './shift.js';

const missions = [
  ['warm', 'Warm the Relays', 'Stage clips before the festival opens.'],
  ['outage', 'Relay Offline', 'Follow the viewers to a backup relay.'],
  ['expiry', 'Replay Stampede', 'Trace why one expired clip reaches the origin repeatedly.'],
];
const drills = [['crash', 'Crash & restart'], ['flaky', 'Delay & loss'], ['partition', 'Partition & heal']];
const byId = id => document.getElementById(id);

function row(title, detail, status, href, action) {
  const entry = document.createElement('li');
  const content = document.createElement('div');
  const heading = document.createElement('h3');
  const summary = document.createElement('p');
  const state = document.createElement('span');
  heading.textContent = title;
  summary.textContent = detail;
  state.textContent = status;
  state.className = 'dispatch-row-state';
  content.append(heading, summary);
  entry.append(content, state);
  if (href) {
    const link = document.createElement('a');
    link.href = href;
    link.textContent = action;
    link.setAttribute('aria-label', `${action} ${title}`);
    entry.append(link);
  }
  return entry;
}

function ratio(fault, kind) {
  const count = fault[`${kind}_delivered`];
  return `${count} / ${count + fault[`${kind}_errors`]}`;
}

function render() {
  const progress = loadCampaign();
  const trials = loadTrials();
  const campaignDone = missions.every(([id]) => progress[id]);
  const stormDone = trials.overlapOff?.stable && trials.overlapOn?.stable;
  const count = missions.filter(([id]) => progress[id]).length;
  const mainAction = byId('next-dispatch');
  const next = missions.find(([id]) => !progress[id]);
  const stormLink = '/chaos?drill=overlap';
  mainAction.href = next ? `/?mission=${next[0]}` : stormLink;
  mainAction.textContent = next ? (count ? `Continue to ${next[1]}` : 'Start the campaign') : (stormDone ? 'Replay Storm Shift' : 'Play Storm Shift');
  byId('dispatch-status').textContent = campaignDone && stormDone
    ? 'Shift complete. The city is back online.'
    : `${count} of 3 campaign missions complete${stormDone ? ' · Storm Shift recovered' : ''}`;

  const harborRuns = Object.values(loadHarbor());
  byId('harbor-log').replaceChildren(...(harborRuns.length ? harborRuns.map(run => row(
    run.title, `${run.prep} prep requests · ${run.origin} origin requests during the wave`, `${run.delivered} / ${run.total} delivered`,
  )) : [row('First delivery', 'Choose a clip and place a copy at a relay.', 'Ready')]));

  byId('mission-log').replaceChildren(...missions.map(([id, title, prompt], index) => {
    const saved = progress[id];
    const available = !index || Boolean(progress[missions[index - 1][0]]);
    let detail = prompt;
    if (saved) {
      detail = `${saved.delivered} delivered · ${saved.origin} origin requests`;
      if (saved.baseline !== null && saved.baseline !== undefined) detail += ` · baseline ${saved.baseline}`;
    }
    const item = row(title, detail, saved ? 'Complete' : available ? 'Ready' : 'Locked', available ? `/?mission=${id}` : '', saved ? 'Replay' : 'Play');
    item.dataset.missionLog = id;
    return item;
  }));

  byId('storm-status').textContent = stormDone
    ? 'Both runs recovered. Compare the viewers served and the extra origin requests spent to stage copies.'
    : 'Test the overlapping outage with reserve copies off and on.';
  for (const [mode, key] of [['off', 'overlapOff'], ['on', 'overlapOn']]) {
    const trial = trials[key];
    byId(`compare-warm-${mode}`).textContent = trial ? ratio(trial.fault, 'warm') : '—';
    byId(`compare-cold-${mode}`).textContent = trial ? ratio(trial.fault, 'cold') : '—';
    byId(`compare-prep-${mode}`).textContent = trial?.reserve_origin ?? '—';
  }
  byId('drill-log').replaceChildren(...drills.map(([id, title]) => {
    const trial = trials[id];
    const detail = trial ? `${trial.fault.delivered} delivered during the fault · ${trial.fault.failovers} rerouted` : 'Available in Chaos lab';
    const status = trial ? (trial.stable ? 'Recovered' : 'Retry') : 'Open';
    return row(title, detail, status, `/chaos?drill=${id}`, trial ? 'Replay' : 'Play');
  }));
}

render();
window.addEventListener('pageshow', event => { if (event.persisted) render(); });
window.addEventListener('storage', render);

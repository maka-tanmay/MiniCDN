const campaignKey = 'relay-city-progress-v1';
const trialKey = 'relay-city-trials-v1';
const campaignMissions = ['warm', 'outage', 'expiry'];
const drills = ['crash', 'flaky', 'partition', 'overlapOn', 'overlapOff'];
let sessionTrials = {};
const isCount = value => Number.isSafeInteger(value) && value >= 0;

function readStorage(key) {
  try {
    const data = JSON.parse(localStorage.getItem(key));
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch { /* The game is playable when browser storage is blocked. */ }
  return {};
}

export function loadCampaign() {
  const saved = readStorage(campaignKey);
  return Object.fromEntries(campaignMissions.flatMap(id => {
    const entry = saved[id];
    return isCount(entry?.delivered) && isCount(entry?.origin) ? [[id, entry]] : [];
  }));
}

export function loadTrials() {
  const saved = {...readStorage(trialKey), ...sessionTrials};
  return Object.fromEntries(drills.flatMap(key => {
    const entry = saved[key];
    const fault = entry?.fault;
    const recovery = entry?.recovery;
    if (typeof entry?.stable !== 'boolean' || !isCount(entry.reserve_origin)
        || !isCount(fault?.delivered) || !isCount(fault?.failovers) || !isCount(recovery?.delivered)) return [];
    if (key.startsWith('overlap') && !['warm_delivered', 'warm_errors', 'cold_delivered', 'cold_errors']
      .every(counter => isCount(fault[counter]))) return [];
    return [[key, entry]];
  }));
}

export function recordTrial(state) {
  if (state.phase !== 'complete' || !state.result) return loadTrials();
  const {fault, recovery, stable} = state.result;
  const key = state.scenario === 'overlap' ? (state.protect ? 'overlapOn' : 'overlapOff') : state.scenario;
  // Keep the full lab snapshot on the server. A log entry only needs the measured outcome.
  const trial = {stable: stable === true, reserve_origin: state.reserve_origin, fault, recovery};
  const trials = loadTrials();
  if (JSON.stringify(trials[key]) === JSON.stringify(trial)) return trials;
  trials[key] = trial;
  try {
    localStorage.setItem(trialKey, JSON.stringify(trials));
    sessionTrials = {};
  } catch {
    sessionTrials[key] = trial;
  }
  return trials;
}

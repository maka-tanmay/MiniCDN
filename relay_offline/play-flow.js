import {clips, locations} from './play-story.js';

const stop = (name, detail) => ({name, detail});

export function dadOutcome(state) {
  const requests = state.result?.routes.filter(route => route.viewer === 'Luz' && route.clip === 'replay') ?? [];
  const served = requests.filter(route => route.served != null);
  return {total: requests.length, delivered: served.length, tower: served[0]?.served};
}

export function placementPreview(state) {
  const dadRoute = state.demand.find(group => group.id === 'east-replay').path;
  const planned = state.plan;
  const copyOn = path => path.find(relay => relay !== state.fault.relay &&
    (planned.relay === relay ? planned.clip : state.slots[relay]) === 'replay');
  const tower = copyOn(dadRoute);
  if (tower) {
    const westRoute = state.demand.find(group => group.id === 'west-replay').path;
    const west = state.wave === 2 ? copyOn(westRoute) : null;
    const westDetail = state.wave === 2 ? west ? ` West Pier can ask ${locations[west]} for another copy.` :
      ' West Pier still has no copy on its route.' : '';
    return {reachable: true, title: 'Dad can reach a copy',
      detail: `${locations[tower]} will have Maya’s video.${westDetail}`};
  }
  if (!dadRoute.includes(planned.relay)) {
    return {reachable: false, title: 'Dad can’t reach this copy', detail: `His screen never asks ${locations[planned.relay]}.`};
  }
  return {reachable: false, title: 'Dad still needs Maya’s solo', detail: `${locations[planned.relay]} will have ${clips[planned.clip]} instead.`};
}

function practice(state, route) {
  const firstPlayed = state.phase === 'awaiting_replay';
  const complete = state.phase === 'complete';
  const replay = state.phase === 'running' && state.live.completed > 0;
  const saved = state.slots.A === 'replay';
  const libraryTrip = route?.cache === 'MISS';
  const path = [
    stop('Jo’s phone', route?.served ? 'Video reached Jo' : 'Testing for Dad'),
    stop('West Tower', saved ? libraryTrip ? 'Fetched and saved the video' : 'Maya’s video is saved here' :
      state.tower_built ? 'No video saved yet' : 'Empty building site'),
  ];
  if (route?.cache !== 'HIT') path.push(stop('Video library', libraryTrip ? 'Sent the original to West Tower' : 'Holds the original'));
  if (firstPlayed) {
    return {title: saved ? 'West Tower saved a copy' : 'The first play did not load', summary: saved ?
      'The shelf was empty, so the tower fetched Maya’s video from the library.' :
      'Jo’s phone will ask the same tower on the next try.', path};
  }
  if (complete) {
    if (libraryTrip) return {title: 'The first play went to the library',
      summary: 'West Tower had to fetch the video before it could send it. Compare the second play to see what the saved copy changed.', path};
    if (route?.cache === 'HIT') return {title: 'The second play stayed local',
      summary: 'Jo watched again from the tower’s saved copy. Dad is still waiting across the harbor.', path};
    return {title: 'Review Jo’s two plays', summary: 'Check the recorded routes before moving on to the storm.', path};
  }
  if (state.phase === 'running') {
    return {title: replay ? 'Jo is trying the saved copy' : 'Follow Jo’s first play', summary:
      replay ? 'Watch whether the tower needs to ask the library again.' : 'Watch where the tower goes when its shelf is empty.', path};
  }
  return state.tower_built ? {title: 'West Tower is ready', summary:
    'Jo’s phone will ask this tower first. Its shelf is empty.', path} :
    {title: 'Set up a tower near Jo', summary:
      'Dad is at East Pier. Test the video with Jo first. The only copy is across the harbor in the library.', path};
}

function storm(state, selected) {
  const dadRoute = state.demand.find(group => group.id === 'east-replay').path;
  const path = [stop('Dad at East Pier', 'Wants Maya’s solo')];
  for (const [index, relay] of dadRoute.entries()) {
    const content = state.plan?.relay === relay ? state.plan.clip : state.slots[relay];
    const label = dadRoute.length === 1 ? 'Only stop' : index ? 'Backup' : 'First stop';
    const offline = state.phase === 'complete' || state.live?.ready;
    const status = relay === state.fault.relay ? offline ? 'Offline' : 'Will go offline' :
      content ? `${state.phase === 'planning' && state.plan?.relay === relay ? 'Plan to save' : 'Has'} ${clips[content]}` : 'Empty shelf';
    path.push(stop(`${label} · ${locations[relay]}`, status));
  }
  if (state.phase === 'complete') {
    const {total, delivered, tower} = dadOutcome(state);
    if (total && delivered === total) {
      const west = state.result.routes.filter(route => route.viewer === 'Jo' && route.clip === 'replay');
      const westPlayed = state.wave === 2 && west.length && west.every(route => route.served);
      const westSummary = state.wave === 2 ? westPlayed ? ' West Pier kept watching too.' :
        ' West Pier still needed a copy at Central Tower.' : '';
      return {title: 'Dad saw Maya sing', summary:
        `${locations[tower]} played its saved copy while the library was down.${westSummary}`, path};
    }
    return {title: delivered ? 'Some East Pier screens played' : 'Dad’s screen stayed dark', summary: delivered ?
      `East Pier got ${delivered} of ${total} plays. Try a new placement to reach the whole group.` :
      'The tower Dad could reach had no copy of Maya’s video.', path};
  }
  if (state.phase === 'running') {
    return {title: 'The crowd is trying to watch', summary:
      'Watch for the requests from East Pier. Their route can only use a tower that stays reachable.', path};
  }
  if (state.plan) return {title: `${locations[state.plan.relay]} was chosen`, summary: '', path};
  if (selected !== 'replay') {
    return {title: `Place the ${clips[selected].toLowerCase()}`, summary: 'Dad is waiting for Maya’s solo.', path};
  }
  return {title: state.wave === 1 ? 'Keep Dad’s video within reach' : 'Help West Pier watch too',
    summary: state.wave === 1 ?
      'Central Tower will go down. Dad’s screen can fall back to East Tower. Pick where to save Maya’s video.' :
      state.slots.C === 'replay' ?
        'Dad has a copy. West Pier will lose its tower and try Central Tower. Put your spare copy where it can help.' :
        'West Pier can try Central Tower. Dad can only try East Tower. Where should your spare copy go?', path};
}

export function flow(state, route, selected) {
  if (state.phase === 'error') {
    return {title: 'The network test stopped', summary: 'Try this scene again to start a fresh test.', path: []};
  }
  if (state.wave === 0) return practice(state, route);
  return storm(state, selected);
}

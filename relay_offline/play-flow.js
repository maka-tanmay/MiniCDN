import {clips, locations} from './play-story.js';

const stop = (name, detail) => ({name, detail});

export function dadOutcome(state) {
  const requests = state.result?.routes.filter(route => route.viewer === 'Luz' && route.clip === 'replay') ?? [];
  const served = requests.filter(route => route.served != null);
  return {total: requests.length, delivered: served.length, tower: served[0]?.served};
}

function placementPreview(state) {
  const {plan} = state;
  const title = `${clips[plan.clip]} at ${locations[plan.relay]}`;
  const summary = !plan.cost ? 'This video is already saved here.' : plan.replaces ?
    `This tower holds one video. The copy will replace ${clips[plan.replaces]}.` :
    'Your spare copy will fill this tower’s empty slot.';
  return {title, summary};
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
    return {title: saved ? 'Jo’s first play worked' : 'The first play did not load', summary: saved ?
      'West Tower fetched the video from the library and kept a copy.' :
      'Jo’s phone will ask the same tower on the next try.', path};
  }
  if (complete) {
    if (libraryTrip) return {title: 'The first play went to the library',
      summary: 'West Tower had to fetch the video before it could send it. Compare the second play to see what the saved copy changed.', path};
    if (route?.cache === 'HIT') return {title: 'Jo played the saved copy',
      summary: 'The second play came straight from West Tower. Dad is still waiting across the harbor.', path};
    return {title: 'Review Jo’s two plays', summary: 'Check the recorded routes before moving on to the storm.', path};
  }
  if (state.phase === 'running') {
    return {title: replay ? 'Jo is replaying the video' : 'Jo is trying the video', summary:
      replay ? 'Watch the saved copy travel back to his phone.' : 'His tower is empty. Follow the request to the library.', path};
  }
  return state.tower_built ? {title: 'Try Jo’s phone', summary:
    'Jo’s phone asks West Tower first. The tower is empty.', path} :
    {title: 'Build near Jo', summary:
      'Test Maya’s video with Jo before helping Dad across the harbor.', path};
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
      'Dad’s phone tried East Tower, but there was no copy of Maya’s solo there.', path};
  }
  if (state.phase === 'running') {
    return {title: 'The crowd is trying to watch', summary:
      'Watch for the requests from East Pier. Their route can only use a tower that stays reachable.', path};
  }
  if (state.plan) return {...placementPreview(state), path};
  if (selected !== 'replay') {
    return {title: `Place the ${clips[selected].toLowerCase()}`, summary: 'Dad is waiting for Maya’s solo.', path};
  }
  return {title: state.wave === 1 ? 'Pick a tower for Dad’s video' : 'Pick a tower for West Pier',
    summary: state.wave === 1 ?
      'The crew saved the full-stage recording at West Tower. Each tower holds one video.' :
      'West Tower is going down. Follow the route from Jo to see which tower still works.', path};
}

export function flow(state, route, selected) {
  if (state.phase === 'error') {
    return {title: 'The network test stopped', summary: 'Try this scene again to start a fresh test.', path: []};
  }
  if (state.wave === 0) return practice(state, route);
  return storm(state, selected);
}

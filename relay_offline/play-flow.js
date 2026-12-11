import {allPlayed, clips, locations} from './play-story.js';

const stop = (name, detail) => ({name, detail});

function placementPreview(state) {
  const {plan} = state;
  const title = `${clips[plan.clip]} at ${locations[plan.relay]}`;
  const summary = !plan.cost ? 'This video is already saved here.' : plan.replaces ?
    `This tower holds one video. The copy will replace ${clips[plan.replaces]}.` :
    'Your spare copy will fill this tower’s empty slot.';
  return {title, summary};
}

function practice(state, route, watched) {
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
    return {title: 'Where will Jo’s replay come from?', summary: saved ?
      'The first play left a copy at West Tower. Tap where you’ll watch for the replay.' :
      'The first play stalled. Tap the place you want to watch as Jo tries again.', path};
  }
  if (complete) {
    if (libraryTrip) return {title: 'The first play went to the library',
      summary: 'West Tower had to fetch the video before it could send it. Compare the second play to see what the saved copy changed.', path};
    if (route?.cache === 'HIT') return {title: 'West Tower sent its saved copy',
      summary: watched === 'library' ?
        'You watched the library. Jo got the video straight from West Tower.' :
        'Jo got the replay from West Tower without another trip to the library.', path};
    return {title: 'Review Jo’s two plays', summary: 'Check the recorded routes before moving on to the storm.', path};
  }
  if (state.phase === 'running') {
    return {title: replay ? 'Jo is replaying the video' : 'Jo is trying the video', summary:
      replay ? 'Watch the saved copy travel back to his phone.' : 'His tower is empty. Follow the request to the library.', path};
  }
  return state.tower_built ? {title: 'Try it with Jo', summary:
    'Jo’s phone checks West Tower first. Its shelf is empty.', path} :
    {title: 'Build near Jo', summary:
      'Test Maya’s video with Jo before helping Dad across the harbor.', path};
}

function storm(state, selected, groups) {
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
    const east = groups.find(group => group.id === 'east-replay');
    const west = groups.find(group => group.id === 'west-replay');
    if (!allPlayed(east)) {
      return {title: 'Dad’s screen is still waiting', summary:
        'Dad’s phone couldn’t get the video from the towers it could reach. Try putting a copy on his route.', path};
    }
    const source = state.result.routes.find(route => route.viewer === east.viewer && route.clip === east.clip && route.served);
    if (state.wave === 1) {
      return {title: 'Dad saw Maya sing', summary:
        `“Tell her I saw her bow.” ${locations[source.served]} had a copy ready when the library went down.`, path};
    }
    if (allPlayed(west)) {
      const westSource = state.result.routes.find(route => route.viewer === west.viewer && route.clip === west.clip && route.served);
      return {title: 'Both piers got Maya’s solo', summary:
        'Dad texts Maya, “Save me a seat for the next one.”',
        path: [...path, stop('Jo at West Pier', `Watched from ${locations[westSource.served]}`)]};
    }
    return {title: 'Dad can watch. Jo’s pier is waiting.', summary:
      'West Tower went down, and the next tower on Jo’s route had no copy. Move your spare and retry.', path};
  }
  if (state.phase === 'running') {
    return {title: state.wave === 1 ? 'Dad is pressing play' : 'Both piers are pressing play', summary:
      'Follow the lines from the phones to see which towers can answer.', path};
  }
  if (state.plan) return {...placementPreview(state), path};
  if (selected !== 'replay') {
    return {title: `Place the ${clips[selected].toLowerCase()}`, summary: 'Dad is waiting for Maya’s solo.', path};
  }
  return {title: state.wave === 1 ? 'Save a copy for Dad' : 'Jo’s pier wants a replay',
    summary: state.wave === 1 ?
      'West Tower holds the full show. Put Maya’s solo on Dad’s route before the library goes down.' :
      'Maya and the crew want to watch together. Dad has his copy, and West Tower is next to go down.', path};
}

export function flow(state, route, selected, groups, watched) {
  if (state.phase === 'error') {
    return {title: 'The network test stopped', summary: 'Try this scene again to start a fresh test.', path: []};
  }
  if (state.wave === 0) return practice(state, route, watched);
  return storm(state, selected, groups);
}

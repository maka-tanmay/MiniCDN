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

function practice(state, route, followingLibrary) {
  const firstPlayed = state.phase === 'awaiting_replay';
  const complete = state.phase === 'complete';
  const replay = state.phase === 'running' && state.live.completed > 0;
  const saved = state.slots.A === 'replay';
  const libraryTrip = route?.cache === 'MISS';
  const path = [
    stop('Your phone', route?.served ? 'Video received' : 'Checking the recording'),
    stop('West Tower', saved ? libraryTrip ? 'Fetched and saved the video' : 'Maya’s video is saved here' :
      state.tower_built ? 'No video saved yet' : 'Empty building site'),
  ];
  if (route?.cache !== 'HIT') path.push(stop('Video library', libraryTrip ? 'Sent the original to West Tower' : 'Holds the original'));
  if (firstPlayed) {
    if (libraryTrip && !followingLibrary) {
      return {title: 'West Tower was empty', summary: 'Your phone asked for the video. The tower had to get it from the library.',
        path: [stop('Your phone', 'Asked West Tower'), stop('West Tower', 'No video saved yet')]};
    }
    return saved ? {title: 'That’s Maya’s song!', summary: 'West Tower sent you the video and kept a copy. Try playing it again.', path} :
      {title: 'Your video stalled', summary: 'Try playing it again.', path};
  }
  if (complete) {
    if (libraryTrip) return {title: 'The first play went to the library',
      summary: 'West Tower had to fetch the video before it could send it. Compare the second play to see what the saved copy changed.', path};
    if (route?.cache === 'HIT') return {title: 'Your replay came from West Tower',
      summary: 'The saved copy worked without the library. Dad’s phone can’t reach West Tower from East Pier.', path};
    return {title: 'Review your two plays', summary: 'Check the recorded routes before moving on to the storm.', path};
  }
  if (state.phase === 'running') {
    return {title: replay ? 'Playing again…' : 'Looking for the recording…', summary: '', path};
  }
  if (!state.tower_built) return {title: 'Check the recording for Dad',
    summary: 'The festival library has the recordings. Your phone needs a nearby tower to play one.', path};
  return {title: 'West Tower is ready', summary: 'Play the recording on your phone to check it’s Maya’s song.', path};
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
        path: [...path, stop('You at West Pier', `Watched from ${locations[westSource.served]}`)]};
    }
    return {title: 'Dad can watch. Your pier is waiting.', summary:
      'West Tower went down, and the next tower on your route had no copy. Move your spare and retry.', path};
  }
  if (state.phase === 'running') {
    return {title: state.wave === 1 ? 'Dad is pressing play' : 'Both piers are pressing play', summary:
      '', path};
  }
  if (state.plan) return {...placementPreview(state), path};
  if (selected !== 'replay') {
    return {title: `Place the ${clips[selected].toLowerCase()}`, summary: 'Dad is waiting for Maya’s solo.', path};
  }
  return {title: state.wave === 1 ? 'Save a copy for Dad' : 'Your pier wants a replay',
    summary: state.wave === 1 ?
      'A storm will cut off the library. Save Maya’s song at a tower on Dad’s dotted route.' :
      'West Tower is going down. Put your spare copy on your route.', path};
}

export function flow(state, route, selected, groups, followingLibrary) {
  if (state.phase === 'error') {
    return {title: 'The network test stopped', summary: 'Try this scene again to start a fresh test.', path: []};
  }
  if (state.wave === 0) return practice(state, route, followingLibrary);
  return storm(state, selected, groups);
}

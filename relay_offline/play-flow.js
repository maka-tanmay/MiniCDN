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
    stop('Jo’s phone', route?.served ? 'Video reached Jo' : 'Testing for Dad'),
    stop('West Tower', saved ? libraryTrip ? 'Fetched and saved the video' : 'Maya’s video is saved here' :
      state.tower_built ? 'No video saved yet' : 'Empty building site'),
  ];
  if (route?.cache !== 'HIT') path.push(stop('Video library', libraryTrip ? 'Sent the original to West Tower' : 'Holds the original'));
  if (firstPlayed) {
    if (libraryTrip && !followingLibrary) {
      return {title: 'West Tower was empty', summary: 'Jo asked the tower first. It needed to fetch the video.',
        path: [stop('Jo’s phone', 'Asked West Tower'), stop('West Tower', 'No video saved yet')]};
    }
    return saved ? {title: 'West Tower saved a copy', summary: 'The tower got Maya’s video from the library and kept a copy for next time.', path} :
      {title: 'Jo’s video stalled', summary: 'Try playing it again.', path};
  }
  if (complete) {
    if (libraryTrip) return {title: 'The first play went to the library',
      summary: 'West Tower had to fetch the video before it could send it. Compare the second play to see what the saved copy changed.', path};
    if (route?.cache === 'HIT') return {title: 'West Tower sent its saved copy',
      summary: 'Jo got the video without another trip to the library.', path};
    return {title: 'Review Jo’s two plays', summary: 'Check the recorded routes before moving on to the storm.', path};
  }
  if (state.phase === 'running') {
    return {title: replay ? 'Jo is playing it again…' : 'Jo is pressing play…', summary: '', path};
  }
  return {title: 'Test the video with Jo', summary: 'His phone will ask West Tower first.', path};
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
      '', path};
  }
  if (state.plan) return {...placementPreview(state), path};
  if (selected !== 'replay') {
    return {title: `Place the ${clips[selected].toLowerCase()}`, summary: 'Dad is waiting for Maya’s solo.', path};
  }
  return {title: state.wave === 1 ? 'Save a copy for Dad' : 'Jo’s pier wants a replay',
    summary: state.wave === 1 ?
      'Put your one copy of Maya’s solo on Dad’s dotted route.' :
      'West Tower is going down. Put your spare copy on Jo’s route.', path};
}

export function flow(state, route, selected, groups, followingLibrary) {
  if (state.phase === 'error') {
    return {title: 'The network test stopped', summary: 'Try this scene again to start a fresh test.', path: []};
  }
  if (state.wave === 0) return practice(state, route, followingLibrary);
  return storm(state, selected, groups);
}

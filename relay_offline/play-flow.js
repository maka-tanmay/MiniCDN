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
      detail: `${locations[tower]} is on his route and will have Maya’s video.${westDetail}`};
  }
  if (!dadRoute.includes(planned.relay)) {
    return {reachable: false, title: 'Dad’s route misses this copy', detail: `His screen never asks ${locations[planned.relay]}. You can change your plan or try it.`};
  }
  return {reachable: false, title: 'Dad’s route misses this copy', detail: `${locations[planned.relay]} will have ${clips[planned.clip]}, and Dad is asking for Maya’s solo.`};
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
      'Jo’s phone asked West Tower. Its shelf was empty, so it fetched the video from the library. Play it again to see what changes.' :
      'Jo’s phone could not get the video on the first try. Play it again to check the same tower.', path};
  }
  if (complete) {
    if (libraryTrip) return {title: 'The first play went to the library',
      summary: 'West Tower had to fetch the video before it could send it. Compare the second play to see what the saved copy changed.', path};
    if (route?.cache === 'HIT') return {title: 'The second play stayed local',
      summary: 'The same phone and the same tower. The saved copy made the difference. Now get the video to Dad during the storm.', path};
    return {title: 'Review Jo’s two plays', summary: 'Check the recorded routes before moving on to the storm.', path};
  }
  if (state.phase === 'running') {
    return {title: replay ? 'Jo is trying the saved copy' : 'Follow Jo’s first play', summary:
      replay ? 'Watch whether the tower needs to ask the library again.' : 'Watch where the tower goes when its shelf is empty.', path};
  }
  return state.tower_built ? {title: 'Try the video with Jo', summary:
    'You built West Tower. It’s the first place Jo’s phone will ask for the video. Right now it has an empty shelf.', path} :
    {title: 'Set up a tower near Jo', summary:
      'Dad is at East Pier. Test the video with Jo first. The only copy is across the harbor in the library.', path};
}

function storm(state) {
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
      const next = state.wave === 2 ? ' Next, watch a separate test restart the servers and check whether traffic settles.' : '';
      return {title: 'Dad’s screen played', summary:
        `${locations[tower]} sent its saved copy. Dad’s group received ${delivered} of ${total} requested plays with the library offline.${next}`, path};
    }
    return {title: delivered ? 'Some East Pier screens played' : 'Dad’s screen stayed dark', summary: delivered ?
      `East Pier got ${delivered} of ${total} plays. Try a new placement to reach the whole group.` :
      'The towers he could reach didn’t have Maya’s video. Try a tower on Dad’s route.', path};
  }
  if (state.phase === 'running') {
    return {title: 'The crowd is trying to watch', summary:
      'Watch for the requests from East Pier. Their route can only use a tower that stays reachable.', path};
  }
  return {title: state.wave === 1 ? 'Keep Dad’s video within reach' : 'Keep the replay playing at both piers',
    summary: state.wave === 1 ?
      'The storm is about to cut off the library and Central Tower. Pick a tower on Dad’s route for Maya’s video.' :
      state.slots.C === 'replay' ?
        'Dad already has a copy at East Tower. West Pier will lose West Tower and try Central Tower next. Use your new copy to get the video to West Pier.' :
        'West Pier can ask Central Tower, and Dad can only ask East Tower. Pick whose screen needs your one new copy.', path};
}

export function flow(state, route) {
  if (state.phase === 'error') {
    return {title: 'The network test stopped', summary: 'Try this scene again to start a fresh test.', path: []};
  }
  if (state.wave === 0) return practice(state, route);
  return storm(state);
}

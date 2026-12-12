import {clips, locations, viewerName} from './play-story.js';

const note = (plain, term, definition, example) => ({plain, term, definition, example});

export function placementNote(plan) {
  const place = locations[plan.relay];
  if (!plan.cost) {
    return note(`${place} already has the video. Your plan leaves it on the shelf.`,
      'Cache reuse', 'Serving an existing copy avoids another fetch.',
      'Like reopening a song you already downloaded.');
  }
  if (plan.replaces) {
    return note(`${place} has room for one video. If you send this plan, ${clips[plan.clip]} takes the place of ${clips[plan.replaces]}.`,
      'Eviction', 'Removing a stored copy to make space for another.',
      'Like deleting a downloaded movie when your phone is full.');
  }
  return note(`Your plan will put a copy of ${clips[plan.clip]} at ${place} before the crowd presses play.`,
    'Replication', 'Keeping another copy at a second place.',
    'Like printing a poster for a second pickup desk.');
}

export function dashboardNote(action, state, selected) {
  if (action === 'build') {
    return note('You placed West Tower. Your phone will ask it for the video first. Its shelf is empty.',
      'Edge server', 'A computer near viewers that can store and serve copies.',
      'Like opening a neighborhood pickup counter. It needs stock before it can fill orders locally.');
  }
  if (action === 'pick') {
    return note(`You picked ${clips[selected]}. Choose a tower to decide where its copy will go.`,
      'Cache', 'A place that holds copies close to the people who use them.',
      'Like a pickup counter that keeps popular orders ready.');
  }
  if (action === 'stage') return placementNote(state.plan);
  if (action === 'undo') {
    return note('Your plan is gone. The videos already at the towers are still there.',
      'Planning', 'Choosing a change before making it.',
      'Like emptying your basket before checking out.');
  }
  if (action === 'reset') {
    return note('The story starts over with an empty building site and the original video at the library.',
      'Reset', 'Returning a system to its starting state.',
      'Like setting up a board game again with every piece back in its box.');
  }
  if (action === 'motion') {
    return note('You changed how the harbor moves on screen. Every play still makes the same requests.',
      'Visualization', 'A picture of what the system is doing.',
      'Like pausing an animated weather map while the weather outside keeps changing.');
  }
  if (action === 'retry') {
    return note('The same crowd is waiting again, and the towers are back to the copies they started this scene with.',
      'Controlled test', 'Keeping the setup the same so you can see what your new placement changes.',
      'Like testing two routes to school at the same time of day.');
  }
  if (state.wave === 2) {
    return note('The next crowd uses different routes. Any video left at a tower that stayed up carries forward.',
      'Preserved copies', 'A copy already stored at a working tower can serve a new request.',
      'Like leaving a spare charger at a friend’s place for your next visit.');
  }
  return note('One tower is about to go down. Viewers can try the backup tower on their route.',
    'Failover', 'Trying a backup when the first place cannot answer.',
    'Like taking a marked detour when your usual street closes.');
}

export function deliveryNote(state) {
  const {result} = state;
  if (state.wave > 0) {
    if (result) {
      return note(`${result.delivered} of ${result.total} requests got their video while the library was down. A reachable tower with the right copy could still help.`,
        'Availability', 'Whether people can get what they requested.',
        'Like a closed shop whose pickup lockers can still hand out orders already inside.');
    }
    return note(state.live.ready ? 'The storm has cut off the library and one tower. Requests are trying their listed routes.' :
      'The towers are preparing your copy plan. The storm starts before the crowd’s requests go out.',
    'Outage', 'A place or connection that people can normally use is unavailable.',
    'Like a road closure that makes one pickup counter unreachable.');
  }
  if (!result && state.phase === 'running' && state.live.completed === 1) {
    return note('You asked the same tower for the same video again. This time the tower can check the shelf it just filled.',
      'Cache lookup', 'Checking for a saved copy before asking the library.',
      'Like looking at the pickup counter before sending someone to the main shop.');
  }
  const route = result?.routes.at(-1) ?? state.live?.route;
  if (route) return introTripNote(route, (result?.routes.length ?? state.live.completed) - 1);
  return note('Your phone asks West Tower for Maya’s video. This is the first play.',
    'Video request', 'A message asking a service to send a video.',
    'Like placing an order at a pickup counter.');
}

export function introTripNote(route, index) {
  if (route.cache === 'MISS') {
    return note('West Tower was empty. It asked the library for the video, saved a copy, then sent the video to you.',
      'Cache miss', 'The nearby tower did not have the requested video yet.',
      'Like a pickup counter getting an item from the main shop the first time someone orders it.');
  }
  if (route.cache === 'HIT') {
    return note(index === 1 ? 'The same tower still had the saved copy. You watched it with no second trip to the library.' :
      'West Tower had a saved copy and sent it to you.',
    'Cache hit', 'The nearby tower can answer from a saved copy.',
    'Like picking up an order already waiting at the counter.');
  }
  return traceNote(route, route.path.length);
}

export function traceNote(route, step, mode) {
  if (mode === 'pick') {
    return note(`You chose one of the recorded trips for ${viewerName(route.viewer)}.`,
      'Request trace', 'The places a single request tried and what happened at each stop.',
      'Like opening a package’s tracking history.');
  }
  if (mode === 'replay') {
    return note('The map uses the recorded trip while you play or pause it.',
      'Trace playback', 'Showing previously recorded events in order.',
      'Like rewatching a play to see how it happened.');
  }
  const event = route.path[step - 1];
  const location = locations[event.node];
  if (event.status === 'HIT') {
    return note(`${location} had the right video and sent its saved copy.`,
      'Cache hit', 'A saved copy answers the request.',
      'Like picking up an order already waiting for you.');
  }
  if (event.status === 'MISS' || event.status === 'origin unavailable') {
    return note(event.status === 'MISS' ? `${location} got the missing video from the library.` :
      `${location} had no copy and could not reach the library.`,
    'Cache miss', 'The tower has no usable copy. The request can still succeed if another place has it.',
    'Like asking another branch when the closest library has no copy of a book.');
  }
  if (step < route.path.length) {
    return note(`This try at ${location} failed. The trace shows another tower next.`,
      'Failover', 'Using a backup after the first place fails.',
      'Like taking a detour after reaching a closed road.');
  }
  return note(`The video was not delivered on this last try at ${location}.`,
    'Failed request', 'The service could not send back the requested video.',
    'Like reaching the last pickup counter and leaving without your order.');
}

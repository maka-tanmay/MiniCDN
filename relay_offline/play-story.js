export const clips = {'replay': 'Maya’s solo', 'camera': 'Full-stage video'};

export const scenes = [
  null,
  {
    title: 'The storm reaches East Pier',
    speaker: 'Luz · East Pier',
    message: 'Jo, your dad is here with me. He’s asking for Maya’s solo. Can you get it onto our screen?',
    brief: 'The storm will cut off the library and Central Tower. West Tower is holding Amir’s full-stage video. Each tower can save one video.',
    advance: 'Take the last call',
  },
  {
    title: 'One last showing',
    speaker: 'Amir · West Pier',
    message: 'Central Tower is back. Now the wind’s knocking out West Tower. Can you keep the replay going for both piers?',
    brief: 'The library and West Tower will be out. Any copy that survived stays in place. You can save one more video before the next crowd presses play.',
  },
];

export const locations = {A: 'West Tower', B: 'Central Tower', C: 'East Tower'};

export function outcomes(demand, routes) {
  return demand.map(group => {
    const observed = routes.filter(route => route.viewer === group.viewer && route.clip === group.clip);
    return {...group, delivered: observed.filter(route => route.served != null).length, total: observed.length};
  });
}

export function pierReply(east, final) {
  if (east.total && east.delivered === east.total) {
    return final ? 'Tell Maya I watched every second.' : 'It’s playing! Dad just waved at the screen.';
  }
  if (east.delivered) return 'Some screens got the solo. I can’t tell if your dad’s screen did.';
  return final ? 'Dad’s screen stayed dark. Can you try a different tower?' : 'Dad’s screen stayed dark. The tower we could reach didn’t have the solo.';
}

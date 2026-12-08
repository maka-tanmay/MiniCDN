export const clips = {'replay': 'Maya’s solo', 'camera': 'Full-stage video'};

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

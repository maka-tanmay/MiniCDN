export const clips = {'replay': 'Maya’s solo', 'camera': 'Full-stage video'};

export const viewerName = viewer => viewer === 'Luz' ? 'Dad' : viewer === 'Jo' ? 'You (Jo)' : viewer;

export const locations = {A: 'West Tower', B: 'Central Tower', C: 'East Tower'};

export function outcomes(demand, routes) {
  return demand.map(group => {
    const observed = routes.filter(route => route.viewer === group.viewer && route.clip === group.clip);
    return {...group, delivered: observed.filter(route => route.served != null).length, total: observed.length};
  });
}

export function allPlayed(group) {
  return Boolean(group?.total && group.delivered === group.total);
}

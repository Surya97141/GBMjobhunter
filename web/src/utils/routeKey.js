// Key for the top-level route transition. Only the FIRST path segment counts,
// so moving between /dashboard/* pages keeps the dashboard layout (and the
// in-memory AI settings and reviewed profile it holds) mounted. Keying on the
// full pathname remounted the layout on every dashboard navigation, which
// dropped a typed provider key and any reviewed profile.
export function routeTransitionKey(pathname) {
  const first = String(pathname ?? '').split('/').filter(Boolean)[0];
  return first ? `/${first}` : '/';
}

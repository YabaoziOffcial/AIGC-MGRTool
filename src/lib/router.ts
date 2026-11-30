import { useEffect, useState } from 'react';

export type View = 'overview' | 'script' | 'storyboard' | 'canvas' | 'assets' | 'delivery' | 'settings';

export type Route =
  | { name: 'home' }
  | { name: 'settings' }
  | { name: 'project'; projectId: string; view: View; query: URLSearchParams };

const VIEWS: View[] = ['overview', 'script', 'storyboard', 'canvas', 'assets', 'delivery', 'settings'];

export function parseHash(hash: string): Route {
  const clean = hash.replace(/^#/, '') || '/';
  const [pathPart, queryPart] = clean.split('?');
  const query = new URLSearchParams(queryPart ?? '');
  const segments = pathPart.split('/').filter(Boolean).map(decodeURIComponent);
  if (segments.length === 0) return { name: 'home' };
  if (segments[0] === 'settings') return { name: 'settings' };
  if (segments[0] === 'p' && segments[1]) {
    const view = (VIEWS.includes(segments[2] as View) ? segments[2] : 'overview') as View;
    return { name: 'project', projectId: segments[1], view, query };
  }
  return { name: 'home' };
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseHash(window.location.hash));
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

export function navigate(path: string, opts: { replace?: boolean } = {}): void {
  const target = path.startsWith('#') ? path : `#${path}`;
  if (opts.replace) {
    window.history.replaceState(null, '', target);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else if (window.location.hash === target) {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    window.location.hash = target;
  }
}

export function projectPath(projectId: string, view: View = 'overview', query?: Record<string, string | null | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== null && value !== undefined && value !== '') params.set(key, value);
  }
  const qs = params.toString();
  return `/p/${projectId}/${view}${qs ? `?${qs}` : ''}`;
}

export function currentPathWith(patch: Record<string, string | null | undefined>): string {
  const route = parseHash(window.location.hash);
  if (route.name !== 'project') return window.location.hash.replace(/^#/, '') || '/';
  const merged: Record<string, string | null | undefined> = {};
  route.query.forEach((v, k) => (merged[k] = v));
  Object.assign(merged, patch);
  return projectPath(route.projectId, route.view, merged);
}

export function replaceQuery(patch: Record<string, string | null | undefined>): void {
  navigate(currentPathWith(patch), { replace: true });
}

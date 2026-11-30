import { useEffect, useState } from 'react';

export type Route =
  | { page: 'jobs' }
  | { page: 'profile' }
  | { page: 'import'; id: number }
  | { page: 'swipe' }
  | { page: 'applying' }
  | { page: 'sheets'; id?: number }
  | { page: 'settings' };

function parse(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/');
  if (parts[0] === 'profile' && parts[1] === 'import' && Number(parts[2])) return { page: 'import', id: Number(parts[2]) };
  if (parts[0] === 'profile') return { page: 'profile' };
  if (parts[0] === 'settings') return { page: 'settings' };
  if (parts[0] === 'swipe') return { page: 'swipe' };
  if (parts[0] === 'applying') return { page: 'applying' };
  if (parts[0] === 'sheets') return Number(parts[1]) ? { page: 'sheets', id: Number(parts[1]) } : { page: 'sheets' };
  return { page: 'jobs' };
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parse(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parse(window.location.hash));
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

export function navigate(path: string) {
  window.location.hash = path;
}

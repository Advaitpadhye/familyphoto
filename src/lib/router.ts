import { useCallback, useEffect, useState } from 'react';

export interface RouteMatch {
  pathname: string;
  view: 'home' | 'albums' | 'album-detail' | 'recent' | 'about' | 'admin';
  albumId?: string;
}

export function parseRoute(pathname: string): RouteMatch {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/admin') {
    return { pathname: '/admin', view: 'admin' };
  }
  if (clean === '/albums') {
    return { pathname: '/albums', view: 'albums' };
  }
  if (clean.startsWith('/albums/')) {
    const albumId = decodeURIComponent(clean.slice('/albums/'.length));
    if (albumId) {
      return { pathname: clean, view: 'album-detail', albumId };
    }
    return { pathname: '/albums', view: 'albums' };
  }
  if (clean === '/recent') {
    return { pathname: '/recent', view: 'recent' };
  }
  if (clean === '/about') {
    return { pathname: '/about', view: 'about' };
  }
  return { pathname: '/', view: 'home' };
}

export function useRouter() {
  const [route, setRoute] = useState<RouteMatch>(() =>
    parseRoute(typeof window !== 'undefined' ? window.location.pathname : '/')
  );

  useEffect(() => {
    const handlePopState = () => {
      setRoute(parseRoute(window.location.pathname));
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const navigate = useCallback((to: string, opts?: { replace?: boolean; scrollTop?: boolean }) => {
    const next = parseRoute(to);
    if (opts?.replace) {
      window.history.replaceState({}, '', to);
    } else if (window.location.pathname !== to) {
      window.history.pushState({}, '', to);
    }
    setRoute(next);
    if (opts?.scrollTop !== false) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, []);

  return { route, navigate };
}

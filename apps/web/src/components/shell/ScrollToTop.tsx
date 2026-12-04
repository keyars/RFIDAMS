import { useLayoutEffect } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * Resets viewport and document scroll position to the very top (y = 0)
 * before paint on every route navigation so clicking any link (Quick actions,
 * Sidebar, Due soon, table rows, etc.) always opens the target page freshly at the top.
 */
export function ScrollToTop() {
  const { pathname, search, key } = useLocation();

  useLayoutEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    const main = document.querySelector('main');
    if (main) {
      main.scrollTop = 0;
    }
  }, [pathname, search, key]);

  return null;
}

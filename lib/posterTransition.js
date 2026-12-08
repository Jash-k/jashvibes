/** Shared-element transition for an App Router push. Unsupported browsers navigate normally. */
export function navigateWithPoster(router, href, image) {
  if (!href) return;
  if (!image || typeof document.startViewTransition !== 'function' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { router.push(href); return; }
  const previous = image.style.viewTransitionName;
  image.style.viewTransitionName = 'jv-poster';
  try {
    const transition = document.startViewTransition(() => new Promise((resolve) => {
      let settled = false;
      const finish = () => { if (settled) return; settled = true; observer.disconnect(); clearTimeout(timer); resolve(); };
      const observer = new MutationObserver(() => { if (document.querySelector('[data-watch-transition-ready]')) finish(); });
      observer.observe(document.documentElement, { childList: true, subtree: true });
      const timer = setTimeout(finish, 2000);
      router.push(href);
    }));
    transition.finished.catch(() => {}).finally(() => { image.style.viewTransitionName = previous; });
  } catch { image.style.viewTransitionName = previous; router.push(href); }
}

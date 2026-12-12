import { THEMES } from '../constants.js';

const ROOT_ATTR = 'data-fd-theme';

/**
 * Apply one of the 4 supported pure-CSS-variable themes to the root element
 * and any open Fate Director portal containers.
 * @param {string} themeId
 */
export function applyTheme(themeId) {
  const valid = THEMES.some((t) => t.id === themeId) ? themeId : 'native';
  if (typeof document === 'undefined') return valid;

  document.documentElement.setAttribute(ROOT_ATTR, valid);
  const portals = document.querySelectorAll('.fd-portal-root, .fd-modal-backdrop, .fd-panel, .fd-popover, .fd-badge');
  for (const el of portals) {
    el.setAttribute(ROOT_ATTR, valid);
  }
  return valid;
}

export function getAppliedTheme() {
  if (typeof document === 'undefined') return 'native';
  return document.documentElement.getAttribute(ROOT_ATTR) || 'native';
}

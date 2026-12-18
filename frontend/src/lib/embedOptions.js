const THEMES = ['light', 'dark'];
const SIZES = ['small', 'medium', 'large'];

export function getEmbedOptions(search, defaultCta) {
  const params = new URLSearchParams(search);
  const theme = params.get('theme');
  const size = params.get('size');
  const cta = params.get('cta')?.trim();

  return {
    theme: THEMES.includes(theme) ? theme : 'light',
    size: SIZES.includes(size) ? size : 'medium',
    cta: cta || defaultCta,
  };
}

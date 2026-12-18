import { describe, expect, it } from 'vitest';
import { getEmbedOptions } from './embedOptions';

describe('getEmbedOptions', () => {
  it('uses the documented defaults when options are missing or invalid', () => {
    expect(getEmbedOptions('', 'Back this campaign')).toEqual({
      theme: 'light',
      size: 'medium',
      cta: 'Back this campaign',
    });
    expect(getEmbedOptions('?theme=sepia&size=huge&cta=%20', 'Fund campaign')).toEqual({
      theme: 'light',
      size: 'medium',
      cta: 'Fund campaign',
    });
  });

  it('accepts supported presentation options and a custom CTA label', () => {
    expect(
      getEmbedOptions('?theme=dark&size=large&cta=Support%20this%20campaign', 'Default')
    ).toEqual({
      theme: 'dark',
      size: 'large',
      cta: 'Support this campaign',
    });
  });
});

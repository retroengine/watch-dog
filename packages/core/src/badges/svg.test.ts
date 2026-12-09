import { describe, expect, it } from 'vitest';
import { BADGE_COLORS, badgeSvg, uptimeColor, uptimeLabel } from './svg';

describe('badgeSvg', () => {
  it('escapes markup in the label and value so no element can be injected', () => {
    const svg = badgeSvg('<script>alert(1)</script>', '"><img onerror=x>', 'green');
    expect(svg).not.toContain('<script');
    expect(svg).not.toContain('<img');
    expect(svg).toContain('&#60;script&#62;alert(1)&#60;/script&#62;');
    expect(svg).toContain('&#34;&#62;&#60;img onerror=x&#62;');
  });

  it('uses only palette colours', () => {
    expect(badgeSvg('api', 'up', 'red')).toContain(`fill="${BADGE_COLORS.red}"`);
  });

  it('sizes each half from the unescaped text length', () => {
    // "a&b" is 3 characters: 6 × 3 + 12 = 30; "up" is 2: 6 × 2 + 12 = 24.
    expect(badgeSvg('a&b', 'up', 'green')).toContain('width="54"');
  });

  it('drops control characters, which would make the XML invalid', () => {
    expect(badgeSvg('a\u0000b\u001bc', 'up', 'green')).toContain('>abc</text>');
  });

  it('shortens very long labels', () => {
    const svg = badgeSvg('x'.repeat(100), 'up', 'green');
    expect(svg).toContain(`>${'x'.repeat(39)}…</text>`);
  });
});

describe('uptimeLabel', () => {
  it('rounds down, so a little downtime never reads as 100%', () => {
    expect(uptimeLabel(0.99999)).toBe('99.99%');
    expect(uptimeLabel(0.9995)).toBe('99.95%');
    expect(uptimeLabel(1)).toBe('100%');
    expect(uptimeLabel(null)).toBe('no data');
  });

  it('colours by how close to perfect it is', () => {
    expect(uptimeColor(0.9995)).toBe('green');
    expect(uptimeColor(0.995)).toBe('yellow');
    expect(uptimeColor(0.95)).toBe('red');
    expect(uptimeColor(null)).toBe('grey');
  });
});

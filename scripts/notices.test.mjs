import { describe, expect, it } from 'vitest';
import { licenseAllowed, render } from './notices.mjs';

describe('licenseAllowed', () => {
  it.each(['MIT', 'ISC', 'Apache-2.0', 'BSD-3-Clause', 'OFL-1.1', 'MPL-2.0', 'CC0-1.0'])('allows %s', (l) => {
    expect(licenseAllowed(l)).toBe(true);
  });

  it.each(['GPL-3.0', 'GPL-2.0-only', 'AGPL-3.0', 'LGPL-2.1', 'UNLICENSED', 'SEE LICENSE IN LICENSE', '', undefined, null])(
    'refuses %s',
    (l) => {
      expect(licenseAllowed(l)).toBe(false);
    },
  );

  it('accepts a choice when one side is allowed', () => {
    expect(licenseAllowed('(BSD-3-Clause OR GPL-2.0)')).toBe(true);
    expect(licenseAllowed('(MIT OR Apache-2.0)')).toBe(true);
    expect(licenseAllowed('(GPL-2.0 OR AGPL-3.0)')).toBe(false);
  });

  it('needs every part of a combination to be allowed', () => {
    expect(licenseAllowed('MIT AND ISC')).toBe(true);
    expect(licenseAllowed('MIT AND GPL-3.0')).toBe(false);
  });
});

describe('render', () => {
  const pkgs = [
    { name: 'a', version: '1.0.0', license: 'MIT', text: 'MIT text' },
    { name: 'b', version: '2.0.0', license: 'MIT', text: 'MIT text\r\n' },
    { name: 'c', version: '3.0.0', license: 'ISC', text: null },
  ];

  it('lists every package and shows each license text once', () => {
    const md = render(pkgs);
    expect(md).toContain('| a | 1.0.0 | MIT |');
    expect(md).toContain('| c | 3.0.0 | ISC |');
    expect(md).toContain('### a@1.0.0, b@2.0.0');
    expect(md.match(/MIT text/g)).toHaveLength(1);
    expect(md).toContain('(no license file in the package; license: ISC)');
  });

  it('cannot be broken out of a code block by a license text', () => {
    const md = render([{ name: 'x', version: '1', license: 'MIT', text: 'a ``` b' }]);
    expect(md).not.toContain('a ``` b');
  });
});

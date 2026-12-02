import { describe, it, expect } from 'vitest';
import { sanitizeHtml } from '../sanitize-html';

describe('sanitizeHtml', () => {
  it('strips dangerous container tags and nested script bypasses', () => {
    const input =
      '<p>Hello</p><script>alert(1)</script><scr<script>ipt>alert(2)</scr</script>ipt><iframe src="https://evil.com"></iframe><style>body{display:none}</style>';
    expect(sanitizeHtml(input)).toBe('<p>Hello</p>');
  });

  it('strips inline event handlers and unsafe javascript:/data: URIs', () => {
    const input =
      '<p onclick="alert(1)">Text</p><a href="javascript:alert(1)" target="_blank">Bad</a><a href="&#x6a;avascript:alert(1)">Hex</a><a href="/templates/sbd-4">Safe</a><a href="https://tenderedgesolutions.co.za" target="_blank">Ext</a>';
    const out = sanitizeHtml(input);
    expect(out).not.toContain('onclick');
    expect(out).not.toContain('javascript:');
    expect(out).toContain('<p>Text</p>');
    expect(out).toContain('<a target="_blank" rel="noopener noreferrer">Bad</a>');
    expect(out).toContain('<a href="/templates/sbd-4">Safe</a>');
    expect(out).toContain(
      '<a href="https://tenderedgesolutions.co.za" target="_blank" rel="noopener noreferrer">Ext</a>',
    );
  });

  it('preserves structured prose and table markup cleanly', () => {
    const input =
      '<h2>Checklist</h2><ul><li><strong>CIPC</strong> certificate<br /></li></ul><table><thead><tr><th colspan="2">Item</th></tr></thead><tbody><tr><td>Valid</td></tr></tbody></table>';
    expect(sanitizeHtml(input)).toBe(
      '<h2>Checklist</h2><ul><li><strong>CIPC</strong> certificate<br /></li></ul><table><thead><tr><th colspan="2">Item</th></tr></thead><tbody><tr><td>Valid</td></tr></tbody></table>',
    );
  });
});

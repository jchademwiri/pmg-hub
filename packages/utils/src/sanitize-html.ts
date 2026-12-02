const DANGEROUS_CONTAINER_RE =
  /<\s*(script|style|iframe|object|embed|svg|math|noscript|template|textarea|title)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi;

const ALLOWED_TAGS = new Set([
  'p',
  'br',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'del',
  'code',
  'pre',
  'blockquote',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'a',
  'hr',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'span',
  'div',
  'sub',
  'sup',
]);

const VOID_TAGS = new Set(['br', 'hr']);

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#([0-9]+);?/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&colon;/gi, ':')
    .replace(/&tab;/gi, '\t')
    .replace(/&newline;/gi, '\n')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&amp;/gi, '&');
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function isSafeHref(rawHref: string): boolean {
  const cleaned = decodeBasicEntities(rawHref)
    .replace(/[\u0000-\u0020\u007f]/g, '')
    .trim();
  if (!cleaned) return false;
  if (cleaned.startsWith('/') && !cleaned.startsWith('//')) return true;
  if (cleaned.startsWith('#')) return true;
  return /^(https?:|mailto:|tel:)/i.test(cleaned);
}

function sanitizeAttributes(tag: string, rawAttrs: string): string {
  if (tag !== 'a' && tag !== 'th' && tag !== 'td') return '';

  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  const kept: string[] = [];
  let hasTargetBlank = false;
  let match: RegExpExecArray | null;

  while ((match = attrRe.exec(rawAttrs)) !== null) {
    const name = match[1]!.toLowerCase();
    const rawVal = (match[2] ?? match[3] ?? match[4] ?? '').trim();

    if (tag === 'a') {
      if (name === 'href' && isSafeHref(rawVal)) {
        kept.push(`href="${escapeAttr(rawVal)}"`);
      } else if (name === 'target' && (rawVal === '_blank' || rawVal === '_self')) {
        kept.push(`target="${rawVal}"`);
        if (rawVal === '_blank') hasTargetBlank = true;
      }
    } else if ((tag === 'th' || tag === 'td') && (name === 'colspan' || name === 'rowspan')) {
      if (/^\d+$/.test(rawVal)) {
        kept.push(`${name}="${rawVal}"`);
      }
    }
  }

  if (tag === 'a' && hasTargetBlank) {
    kept.push('rel="noopener noreferrer"');
  }

  return kept.length > 0 ? ` ${kept.join(' ')}` : '';
}

/**
 * Sanitizes rich HTML using an explicit allowlist of prose/table tags and safe attributes.
 * Strips scripts, styles, event handlers, and unsafe URI schemes such as `javascript:` or `data:`.
 */
export function sanitizeHtml(html: string | null | undefined): string {
  if (!html) return '';

  // Remove dangerous containers repeatedly to defeat nested bypasses
  let cleaned = html;
  let previous = '';
  while (cleaned !== previous) {
    previous = cleaned;
    cleaned = cleaned.replace(DANGEROUS_CONTAINER_RE, '');
  }

  // Strip HTML comments
  cleaned = cleaned.replace(/<!--[\s\S]*?-->/g, '');

  // Filter every remaining tag against the allowlist
  return cleaned.replace(
    /<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*)>/g,
    (full, slash, rawTag, rawAttrs) => {
      const tag = rawTag.toLowerCase();
      if (!ALLOWED_TAGS.has(tag)) {
        return '';
      }
      if (slash) {
        return VOID_TAGS.has(tag) ? '' : `</${tag}>`;
      }
      if (VOID_TAGS.has(tag)) {
        return `<${tag} />`;
      }
      const safeAttrs = sanitizeAttributes(tag, rawAttrs);
      return `<${tag}${safeAttrs}>`;
    },
  );
}

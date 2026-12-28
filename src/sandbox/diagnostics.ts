// "key" also names schedules and other business records. In a URL, keep masking ?key= like other credentials.
const credential = /(?:(?:x[-_])?(?:api|private|secret|access)[-_]?key|(?:access|refresh|auth|id)[-_]?token|token|(?:client[-_]?)?secret|password|passwd|authorization|(?:set[-_]?)?cookie|signature|sig)/i;
const field = new RegExp('^' + credential.source + '$', 'i');
const assignment = new RegExp(String.raw`(["']?\b${credential.source}\b["']?\s*[:=]\s*|\bkey\s*=\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s&,;]+)`, 'gi');

function redactText(text: string): string {
  return text
    .replace(/\b([a-z][a-z\d+.-]*:\/\/)[^/\s?#@"']+@/gi, '$1***@')
    .replace(/\b(Bearer|Basic)\s+[^\s"',;]+/gi, '$1 ***')
    .replace(/\b((?:set-)?cookie\s*:\s*)[^\r\n]*/gi, '$1***')
    .replace(assignment, (_, key, value) => key + (value.startsWith('"') ? '"***"' : value.startsWith("'") ? "'***'" : '***'))
    .replace(/\bsk-[\w-]+/gi, '***');
}

/** Apply only to diagnostics, never to card data, prompt text, or state. */
export function redact(text: string): string {
  // A refusal may carry a JSON receipt, either alone or on a line after the human-readable error.
  if (/^\s*[{[]/.test(text) && /[}\]]\s*$/.test(text)) {
    let data: unknown;
    try { data = JSON.parse(text); }
    catch (error) {
      // Bracketed log messages are still plain text and need the same credential screening.
      if (!(error instanceof SyntaxError)) throw error;
    }
    if (data !== undefined) return JSON.stringify(data, function (key, child) {
      if (field.test(key)) return '***';
      // A state delta stores the field name in path, not next to the value itself.
      if ((key === 'before' || key === 'after' || key === 'value') &&
          Array.isArray(this.path) && this.path.some((part: unknown) => typeof part === 'string' && field.test(part))) return '***';
      return typeof child === 'string' ? redactText(child) : child;
    });
  }
  if (/\n[ \t]*[{[]/.test(text)) return text.split('\n').map(redact).join('\n');
  return redactText(text);
}

export function redactError(error: unknown): string {
  return redact(error instanceof Error && error.message ? error.message : String(error));
}

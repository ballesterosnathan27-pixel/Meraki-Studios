// multiline.js — cleans text but KEEPS line breaks (sanitizeInput deletes them).

/**
 * @param {string} input
 * @param {number} maxLength
 * @param {{ typedNewlines?: boolean }} [options] typedNewlines: also turn a typed "\n" into a real new line
 */
export function cleanMultilineText(input, maxLength = 2000, { typedNewlines = false } = {}) {
    if (typeof input !== 'string') return '';

    let text = input.replace(/\r\n?/g, '\n');
    if (typedNewlines) text = text.replace(/\\n/g, '\n');

    return text
        // remove invisible control characters, but keep new lines (\n) and tabs (\t)
        .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
        .trim()
        .slice(0, maxLength);
}

/** Source-line edits must never be able to introduce another Markdown line. */
export function isSingleLineText(value: string): boolean {
  return !/[\r\n]/u.test(value);
}

export function isValidTaskDescription(text: string): boolean {
  return !text.replace(/\r\n/gu, '').includes('\r');
}

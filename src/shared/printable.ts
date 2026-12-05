/** C0 and C1 control characters other than tab and newline: terminal escapes, carriage returns, bells. */
// eslint-disable-next-line no-control-regex -- finding control characters is the point
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/** Text from outside the toolkit made safe to print: control characters become "?". */
export function printable(text: string): string {
  return text.replace(CONTROL, '?');
}

/** One field on one line: newlines and tabs become spaces, controls "?". */
export function oneLine(text: string): string {
  return printable(text.replace(/[\n\t]/g, ' '));
}

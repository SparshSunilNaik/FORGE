/** Text that is already HTML. Everything else is escaped. */
export class Html {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
  toString(): string {
    return this.text;
  }
}
export type Part = Html | string | number | false | null | undefined | readonly Part[];

export const escape = (text: string) => text.replace(/[&<>"]/g, (sign) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[sign]!);
const show = (part: Part): string => (part instanceof Html ? part.text : Array.isArray(part) ? part.map(show).join('') : part === false || part === null || part === undefined ? '' : escape(String(part)));

export const html = (strings: TemplateStringsArray, ...parts: Part[]) => new Html(strings.reduce((all, text, i) => all + show(parts[i - 1]) + text));
export const raw = (text: string) => new Html(text);

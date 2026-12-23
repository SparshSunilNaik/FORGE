// The small part of Markdown that the documentation of this repository uses. Everything else is escaped.
import { escape } from './html.ts';

export interface Heading { level: number; text: string; id: string }
export const slug = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-');

export function markdown(source: string, link: (target: string) => string): { html: string; headings: Heading[]; plain: Array<{ heading: Heading; text: string }> } {
  const headings: Heading[] = [];
  const plain: Array<{ heading: Heading; text: string }> = [];
  const ids = new Map<string, number>();
  const note = (text: string) => plain.at(-1) && (plain.at(-1)!.text += `${bare(text)} `);

  const inline = (text: string): string => {
    const kept: string[] = [];
    const keep = (html: string) => `\u0000${kept.push(html) - 1}\u0000`;
    const out = escape(text.replace(/`([^`]+)`/g, (_, inner: string) => keep(`<code>${escape(inner)}</code>`))
      .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt: string, target: string) => keep(`<img src="${escape(link(target))}" alt="${escape(alt)}" loading="lazy">`)))
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, inner: string, target: string) => `<a href="${link(target.replace(/&amp;/g, '&'))}">${inner}</a>`)
      .replace(/&lt;(https?:[^\s]+?)&gt;/g, '<a href="$1">$1</a>')
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
    const back = (value: string): string => value.replace(/\u0000(\d+)\u0000/g, (_, i: string) => back(kept[Number(i)]!));
    return back(out);
  };

  const blocks = (lines: string[]): string => {
    let html = '';
    for (let i = 0; i < lines.length; ) {
      const line = lines[i]!;
      if (!line.trim() || line.startsWith('<!--')) {
        i++;
        continue;
      }
      const fence = /^```(\w*)/.exec(line);
      if (fence) {
        const end = lines.indexOf('```', i + 1);
        const text = lines.slice(i + 1, end).join('\n');
        html += `<div class="code"><pre tabindex="0" aria-label="Example"><code>${escape(text)}</code></pre><button type="button" class="copy" data-copy>Copy<span class="hidden"> example</span></button></div>`;
        note(text);
        i = end + 1;
        continue;
      }
      const head = /^(#{1,6}) (.+)$/.exec(line);
      if (head) {
        const text = bare(head[2]!);
        const base = slug(text);
        const seen = ids.get(base) ?? 0;
        ids.set(base, seen + 1);
        const heading = { level: head[1]!.length, text, id: seen ? `${base}-${seen}` : base };
        headings.push(heading);
        plain.push({ heading, text: '' });
        html += `<h${heading.level} id="${heading.id}">${inline(head[2]!)}</h${heading.level}>`;
        i++;
        continue;
      }
      if (line.startsWith('|')) {
        const rows: string[][] = [];
        for (; lines[i]?.startsWith('|'); i++) {
          note(lines[i]!.replace(/\|/g, ' '));
          rows.push(lines[i]!.replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|')));
        }
        html += `<div class="wide" tabindex="0" role="region" aria-label="Table"><table><thead><tr>${rows[0]!.map((cell) => `<th scope="col">${inline(cell)}</th>`).join('')}</tr></thead><tbody>${rows.slice(2).map((row) => `<tr>${row.map((cell) => `<td>${inline(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
        continue;
      }
      if (line.startsWith('>')) {
        const inner: string[] = [];
        for (; lines[i]?.startsWith('>'); i++) inner.push(lines[i]!.replace(/^> ?/, ''));
        html += `<blockquote>${blocks(inner)}</blockquote>`;
        continue;
      }
      const mark = /^([-*]|\d+\.) /.exec(line);
      if (mark) {
        const ordered = /\d/.test(mark[1]!);
        const items: string[][] = [];
        for (; i < lines.length; i++) {
          const now = lines[i]!;
          const own = /^([-*]|\d+\.) +/.exec(now);
          if (own && /\d/.test(own[1]!) === ordered) items.push([now.slice(own[0].length)]);
          else if (/^\s{2,}/.test(now) || (now === '' && /^\s{2,}/.test(lines[i + 1] ?? ''))) items.at(-1)!.push(now.replace(/^ {2,3}/, ''));
          else if (now.trim() === '' || /^(#|```|\||>)/.test(now) || own) break;
          else items.at(-1)!.push(now);
        }
        html += `<${ordered ? 'ol' : 'ul'}>${items.map((item) => `<li>${blocks(item).replace(/^<p>([\s\S]*?)<\/p>/, '$1')}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`;
        continue;
      }
      const text: string[] = [];
      for (; i < lines.length && lines[i]!.trim() && !/^(#{1,6} |```|\||>|([-*]|\d+\.) )/.test(lines[i]!); i++) text.push(lines[i]!);
      if (!text.length) text.push(lines[i++]!);
      note(text.join(' '));
      html += `<p>${inline(text.join('\n'))}</p>`;
    }
    return html;
  };
  return { html: blocks(source.split(/\r?\n/)), headings, plain };
}

const bare = (text: string) => text.replace(/`([^`]+)`/g, '$1').replace(/!?\[([^\]]*)\]\([^)]+\)/g, '$1').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();

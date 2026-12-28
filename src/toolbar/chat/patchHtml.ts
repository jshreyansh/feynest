/**
 * Makes `el` hold `html`, touching only what differs: a growing reply changes
 * at its end, and laying out all of a long one again for each piece of text
 * held the window up. What stays also keeps its selection and scroll.
 */
export function patchHtml(el: Element, html: string): void {
  const template = el.ownerDocument.createElement("template");
  template.innerHTML = html;
  const now = [...el.childNodes];
  const next = [...template.content.childNodes];
  let same = 0;
  while (same < now.length && same < next.length && now[same].isEqualNode(next[same])) same++;
  for (const node of now.slice(same)) node.remove();
  el.append(...next.slice(same));
}

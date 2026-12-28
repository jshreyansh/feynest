/**
 * Makes `el` hold `html`, touching only what differs: a growing reply changes
 * at its end, and laying out all of a long one again for each piece of text
 * held the window up. The block being written grows in place too, down to its
 * last piece of text, so what you selected in it stays selected (T-157).
 */
export function patchHtml(el: Element, html: string): void {
  const template = el.ownerDocument.createElement("template");
  template.innerHTML = html;
  patchChildren(el, template.content);
}

function patchChildren(now: Node, next: Node): void {
  const wanted = [...next.childNodes];
  const had = [...now.childNodes];
  wanted.forEach((node, i) => {
    const old = had[i];
    if (!old) now.appendChild(node);
    else if (!old.isEqualNode(node) && !patchNode(old, node)) now.replaceChild(node, old);
  });
  for (const old of had.slice(wanted.length)) now.removeChild(old);
}

/** Changes `now` into `next`; false when they are different kinds of node. */
function patchNode(now: Node, next: Node): boolean {
  if (now.nodeType !== next.nodeType || now.nodeName !== next.nodeName) return false;
  if (now.nodeType === 1) {
    const from = now as Element;
    const to = next as Element;
    if (from.namespaceURI !== to.namespaceURI) return false;
    for (const { name } of [...from.attributes]) if (!to.hasAttribute(name)) from.removeAttribute(name);
    for (const { name, value } of [...to.attributes]) if (from.getAttribute(name) !== value) from.setAttribute(name, value);
    patchChildren(from, to);
    return true;
  }
  if (!("replaceData" in now)) return false;
  // Only the letters that differ: a selection keeps its place in the rest.
  const text = now as CharacterData;
  const was = text.data;
  const { data } = next as CharacterData;
  const most = Math.min(was.length, data.length);
  let head = 0;
  while (head < most && was[head] === data[head]) head++;
  let tail = 0;
  while (tail < most - head && was[was.length - 1 - tail] === data[data.length - 1 - tail]) tail++;
  text.replaceData(head, was.length - head - tail, data.slice(head, data.length - tail));
  return true;
}

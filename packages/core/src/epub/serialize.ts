// Writes a DOM document as XML, the same bytes in every engine. The engines' own XMLSerializer
// do not agree: on the sample book, jsdom wrote the package document's root as <opf:package>
// where the book (and Chromium) had <package>, and Firefox put a newline after <!DOCTYPE html>.
// A book made in the browser should be the same file the CLI makes, so core writes XML itself.
//
// Names are written as the document has them (prefix and local name), and namespace
// declarations where the document has them. A declaration is added only where an element or
// attribute needs one that is not in scope: the XHTML namespace on the root of a section that
// had to be read as HTML, `xmlns:epub` before an `epub:type` the upgrade added. A declaration
// that contradicts the element's own namespace is an error rather than a guess. Elsewhere the
// output follows the DOM Parsing specification, as jsdom and Chromium do: no XML declaration,
// no line breaks added, `<br />` for HTML void elements, `<x/>` for other empty elements.

const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const XHTML_NS = 'http://www.w3.org/1999/xhtml';

const VOID = new Set(['area', 'base', 'basefont', 'bgsound', 'br', 'col', 'embed', 'frame', 'hr', 'img', 'input', 'keygen', 'link', 'menuitem', 'meta', 'param', 'source', 'track', 'wbr']);

/** Namespaces in scope: prefix ('' for the default namespace) to namespace ('' for none). */
type Scope = ReadonlyMap<string, string>;

const ROOT_SCOPE: Scope = new Map([
  ['xml', XML_NS],
  ['', ''],
]);

export class XmlSerializeError extends Error {
  override name = 'XmlSerializeError';
}

function escapeText(text: string): string {
  return text.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'));
}

/** Attribute values keep tabs and line breaks as references, which reading back would otherwise turn into spaces. */
function escapeAttribute(value: string): string {
  return value.replace(/[&"<>\t\n\r]/g, (c) => {
    switch (c) {
      case '&':
        return '&amp;';
      case '"':
        return '&quot;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '\t':
        return '&#x9;';
      case '\n':
        return '&#xA;';
      default:
        return '&#xD;';
    }
  });
}

function doctype(node: DocumentType): string {
  let out = `<!DOCTYPE ${node.name}`;
  if (node.publicId) out += ` PUBLIC "${node.publicId}"`;
  if (node.systemId && !node.publicId) out += ' SYSTEM';
  if (node.systemId) out += ` "${node.systemId}"`;
  return `${out}>`;
}

function element(el: Element, inherited: Scope, out: string[]): void {
  const scope = new Map(inherited);
  const own = new Map<string, string>();
  for (const attr of Array.from(el.attributes)) {
    if (attr.namespaceURI === XMLNS_NS) {
      const prefix = attr.prefix === 'xmlns' ? attr.localName : '';
      own.set(prefix, attr.value);
      scope.set(prefix, attr.value);
    } else if (attr.namespaceURI === null && (attr.name === 'xmlns' || attr.name.startsWith('xmlns:'))) {
      throw new XmlSerializeError(`<${el.nodeName}> has a namespace declaration ${attr.name} that is not one`);
    }
  }
  const name = el.prefix ? `${el.prefix}:${el.localName}` : el.localName;
  let tag = `<${name}`;
  /** Declares `prefix` as `namespace` on this element, unless it already means that here. */
  const declare = (prefix: string, namespace: string): void => {
    if (scope.get(prefix) === namespace) return;
    if (own.has(prefix)) throw new XmlSerializeError(`<${name}> declares ${prefix ? `xmlns:${prefix}` : 'xmlns'}="${own.get(prefix)}" but needs it to be ${namespace || 'empty'}`);
    if (prefix && !namespace) throw new XmlSerializeError(`<${name}> uses the prefix ${prefix} with no namespace`);
    tag += prefix ? ` xmlns:${prefix}="${escapeAttribute(namespace)}"` : ` xmlns="${escapeAttribute(namespace)}"`;
    scope.set(prefix, namespace);
  };
  declare(el.prefix ?? '', el.namespaceURI ?? '');
  for (const attr of Array.from(el.attributes)) {
    if (attr.namespaceURI === XMLNS_NS || attr.namespaceURI === null) {
      tag += ` ${attr.name}="${escapeAttribute(attr.value)}"`;
    } else if (attr.namespaceURI === XML_NS) {
      tag += ` xml:${attr.localName}="${escapeAttribute(attr.value)}"`;
    } else {
      if (!attr.prefix) throw new XmlSerializeError(`<${name}> has an attribute ${attr.localName} in ${attr.namespaceURI} without a prefix`);
      declare(attr.prefix, attr.namespaceURI);
      tag += ` ${attr.prefix}:${attr.localName}="${escapeAttribute(attr.value)}"`;
    }
  }
  if (!el.firstChild) {
    if (el.namespaceURI !== XHTML_NS) {
      out.push(`${tag}/>`);
      return;
    }
    if (VOID.has(el.localName)) {
      out.push(`${tag} />`);
      return;
    }
  }
  out.push(`${tag}>`);
  // <template> keeps its content in a fragment of its own; written as the element's children.
  const children = el.namespaceURI === XHTML_NS && el.localName === 'template' && 'content' in el ? (el as HTMLTemplateElement).content.childNodes : el.childNodes;
  for (const child of Array.from(children)) write(child, scope, out);
  out.push(`</${name}>`);
}

function write(node: Node, scope: Scope, out: string[]): void {
  switch (node.nodeType) {
    case 1: // ELEMENT_NODE
      element(node as Element, scope, out);
      return;
    case 3: // TEXT_NODE
      out.push(escapeText((node as Text).data));
      return;
    case 4: // CDATA_SECTION_NODE
      out.push(`<![CDATA[${(node as CDATASection).data}]]>`);
      return;
    case 7: // PROCESSING_INSTRUCTION_NODE
      out.push(`<?${(node as ProcessingInstruction).target} ${(node as ProcessingInstruction).data}?>`);
      return;
    case 8: // COMMENT_NODE
      out.push(`<!--${(node as Comment).data}-->`);
      return;
    case 9: // DOCUMENT_NODE
    case 11: // DOCUMENT_FRAGMENT_NODE
      for (const child of Array.from(node.childNodes)) write(child, scope, out);
      return;
    case 10: // DOCUMENT_TYPE_NODE
      out.push(doctype(node as DocumentType));
      return;
    default:
      throw new XmlSerializeError(`cannot write a node of type ${node.nodeType} as XML`);
  }
}

/** `node` as XML: a document's doctype, comments and root, without an XML declaration. */
export function serializeXml(node: Node): string {
  const out: string[] = [];
  write(node, ROOT_SCOPE, out);
  return out.join('');
}

import { parse, parseFragment, serialize } from "parse5";

const TEXT_BLOCKLIST = new Set(["script", "style", "template"]);
const INLINE_EDIT_TAGS = new Set(["a", "b", "br", "code", "del", "em", "i", "ins", "mark", "s", "small", "span", "strong", "sub", "sup", "u"]);

function escapeHtmlText(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeHtmlAttribute(value) {
  return escapeHtmlText(value).replaceAll('"', "&quot;");
}

function collectElements(node, file, elements, elementPath = []) {
  if (node.tagName && node.sourceCodeLocation?.startTag) {
    const location = node.sourceCodeLocation;
    const childElements = (node.childNodes ?? []).filter((child) => child.tagName);
    const textEditable = Boolean(
      location.endTag &&
      !TEXT_BLOCKLIST.has(node.tagName) &&
      childElements.length === 0,
    );
    const htmlEditable = Boolean(
      location.endTag &&
      !TEXT_BLOCKLIST.has(node.tagName) &&
      childElements.every((child) => INLINE_EDIT_TAGS.has(child.tagName)),
    );
    const id = `hs-${elementPath.map((part) => part.toString(36)).join("-")}`;
    elements.push({
      id,
      file,
      tagName: node.tagName,
      textEditable,
      htmlEditable,
      startOffset: location.startOffset,
      endOffset: location.endOffset,
      startTagStart: location.startTag.startOffset,
      startTagEnd: location.startTag.endOffset,
      endTagStart: location.endTag?.startOffset ?? null,
      endTagEnd: location.endTag?.endOffset ?? null,
    });
  }

  let elementIndex = 0;
  for (const child of node.childNodes ?? []) {
    const childPath = child.tagName
      ? [...elementPath, elementIndex++]
      : elementPath;
    collectElements(child, file, elements, childPath);
  }
}

function bridgeScript(bridgeNonce, file) {
  const serializedNonce = JSON.stringify(bridgeNonce);
  const serializedFile = JSON.stringify(file);
  return `<script data-html-studio-bridge>(function(){
    const nonce=${serializedNonce};
    const page=${serializedFile};
    let selected=null;
    let viewportTimer=null;
    const outline=document.createElement('div');
    outline.setAttribute('aria-hidden','true');
    Object.assign(outline.style,{position:'fixed',display:'none',pointerEvents:'none',zIndex:'2147483646',border:'2px solid #6857f5',borderRadius:'5px',boxShadow:'0 0 0 3px rgba(104,87,245,.18)'});
    document.documentElement.appendChild(outline);
    function draw(element){
      const rect=element.getBoundingClientRect();
      Object.assign(outline.style,{display:'block',left:rect.left+'px',top:rect.top+'px',width:rect.width+'px',height:rect.height+'px'});
      return rect;
    }
    function post(type,payload){parent.postMessage({source:'html-studio',nonce,page,type,...payload},'*');}
    function reportViewport(){
      if(viewportTimer!==null)return;
      viewportTimer=setTimeout(()=>{
        viewportTimer=null;
        post('html-studio:viewport',{scroll:{x:scrollX,y:scrollY}});
      },0);
    }
    addEventListener('message',(event)=>{
      const data=event.data;
      if(data?.source!=='html-studio-host')return;
      if(data.type==='restore-scroll'){
        const x=Number(data.x);
        const y=Number(data.y);
        if(Number.isFinite(x)&&Number.isFinite(y)){
          scrollTo(x,y);
          post('html-studio:scroll-restored',{scroll:{x,y}});
        }
        return;
      }
      if(data.type==='revert-html'){
        const element=[...document.querySelectorAll('[data-html-studio-id]')].find(candidate=>candidate.dataset.htmlStudioId===data.id);
        if(element&&(element.innerHTML??'')===String(data.expected??'')){
          element.innerHTML=String(data.value??'');
          if(selected===element)draw(element);
        }
      }
    });
    function placeCaret(element,x,y){
      const selection=getSelection();
      let range=null;
      if(document.caretPositionFromPoint){
        const position=document.caretPositionFromPoint(x,y);
        if(position&&element.contains(position.offsetNode)){
          range=document.createRange();
          range.setStart(position.offsetNode,position.offset);
          range.collapse(true);
        }
      }else if(document.caretRangeFromPoint){
        const candidate=document.caretRangeFromPoint(x,y);
        if(candidate&&element.contains(candidate.startContainer))range=candidate;
      }
      if(range){selection.removeAllRanges();selection.addRange(range);}
    }
    document.addEventListener('click',(event)=>{
      const element=event.target.closest?.('[data-html-studio-id]');
      if(!element)return;
      selected=element;
      const rect=draw(element);
      post('html-studio:selection',{id:element.dataset.htmlStudioId,tagName:element.tagName.toLowerCase(),text:element.innerText??'',rect:{left:rect.left,top:rect.top,width:rect.width,height:rect.height}});
    },true);
    document.addEventListener('dblclick',(event)=>{
      const element=event.target.closest?.('[data-html-studio-html-editable="true"]');
      if(!element||!event.isTrusted)return;
      event.preventDefault();
      const initialHtml=element.innerHTML??'';
      element.contentEditable='true';
      element.focus({preventScroll:true});
      placeCaret(element,event.clientX,event.clientY);
      element.addEventListener('blur',()=>{
        element.contentEditable='false';
        const value=element.innerHTML??'';
        if(value!==initialHtml)post('html-studio:edit-html',{id:element.dataset.htmlStudioId,value,before:initialHtml,scroll:{x:scrollX,y:scrollY}});
      },{once:true});
    },true);
    addEventListener('scroll',()=>{if(selected)draw(selected);reportViewport();},true);
    addEventListener('resize',()=>selected&&draw(selected));
    reportViewport();
  })();</script>`;
}

export function instrumentHtml(source, { file, bridgeNonce }) {
  const document = parse(source, { sourceCodeLocationInfo: true });
  const elements = [];
  collectElements(document, file, elements);

  let html = source;
  const insertions = elements
    .map((element) => {
      const tag = source.slice(element.startTagStart, element.startTagEnd);
      const closeLength = tag.endsWith("/>") ? 2 : 1;
      return {
        offset: element.startTagEnd - closeLength,
        value: ` data-html-studio-id="${element.id}"${element.textEditable ? ' data-html-studio-text-editable="true"' : ""}${element.htmlEditable ? ' data-html-studio-html-editable="true"' : ""}`,
      };
    })
    .sort((left, right) => right.offset - left.offset);

  for (const insertion of insertions) {
    html = html.slice(0, insertion.offset) + insertion.value + html.slice(insertion.offset);
  }

  const bridge = bridgeScript(bridgeNonce, file);
  const bodyEnd = html.toLowerCase().lastIndexOf("</body>");
  html = bodyEnd >= 0
    ? html.slice(0, bodyEnd) + bridge + html.slice(bodyEnd)
    : html + bridge;

  return { html, elements };
}

function assertTextEditable(element) {
  if (!element?.textEditable || element.endTagStart == null) {
    throw new Error("Element is not directly text-editable");
  }
}

export function editElementText(source, element, value) {
  assertTextEditable(element);
  return (
    source.slice(0, element.startTagEnd) +
    escapeHtmlText(value) +
    source.slice(element.endTagStart)
  );
}

function sanitizeInlineHtml(value) {
  const fragment = parseFragment(String(value));
  const visit = (node) => {
    if (node.tagName && !INLINE_EDIT_TAGS.has(node.tagName)) {
      throw new Error(`Unsafe inline markup: <${node.tagName}> is not allowed`);
    }
    if (node.attrs) {
      node.attrs = node.attrs.filter((attribute) => {
        const name = attribute.name.toLowerCase();
        if (name.startsWith("on")) {
          throw new Error(`Unsafe inline markup attribute: ${attribute.name}`);
        }
        if (["href", "src"].includes(name) && /^\s*javascript:/i.test(attribute.value)) {
          throw new Error(`Unsafe inline markup URL: ${attribute.value}`);
        }
        return !name.startsWith("data-html-studio-") && name !== "contenteditable";
      });
    }
    for (const child of node.childNodes ?? []) visit(child);
  };
  visit(fragment);
  return serialize(fragment);
}

export function editElementHtml(source, element, value) {
  if (!element?.htmlEditable || element.endTagStart == null) {
    throw new Error("Element is not directly HTML-editable");
  }
  return source.slice(0, element.startTagEnd) + sanitizeInlineHtml(value) + source.slice(element.endTagStart);
}

export function editElementAttribute(source, element, name, value) {
  if (!element || (!element.startTagStart && element.startTagStart !== 0)) {
    throw new Error("Element does not have a source start tag");
  }
  if (!/^[a-z][a-z0-9:_-]*$/i.test(name) || /^on/i.test(name) || /^data-html-studio-/i.test(name)) {
    throw new Error(`Invalid or protected HTML attribute: ${name}`);
  }

  const startTag = source.slice(element.startTagStart, element.startTagEnd);
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const attributePattern = new RegExp(`\\s${escapedName}(?:\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s>]+))?`, "i");
  const match = startTag.match(attributePattern);
  const serialized = ` ${name}="${escapeHtmlAttribute(String(value))}"`;
  let editedTag;
  if (match) {
    editedTag = startTag.slice(0, match.index) + serialized + startTag.slice(match.index + match[0].length);
  } else {
    const closeLength = startTag.endsWith("/>") ? 2 : 1;
    editedTag = startTag.slice(0, -closeLength) + serialized + startTag.slice(-closeLength);
  }
  return source.slice(0, element.startTagStart) + editedTag + source.slice(element.startTagEnd);
}

function parseDeclarations(style) {
  return style
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const colon = part.indexOf(":");
      return colon < 0
        ? { property: part, value: "" }
        : { property: part.slice(0, colon).trim(), value: part.slice(colon + 1).trim() };
    });
}

export function editElementStyle(source, element, property, value) {
  if (!element?.startTagStart && element?.startTagStart !== 0) {
    throw new Error("Element does not have a source start tag");
  }
  if (!/^-?[a-z][a-z0-9-]*$/i.test(property)) {
    throw new Error(`Invalid CSS property: ${property}`);
  }

  const startTag = source.slice(element.startTagStart, element.startTagEnd);
  const styleMatch = startTag.match(/\sstyle\s*=\s*(["'])([\s\S]*?)\1/i);
  let editedTag;

  if (styleMatch) {
    const declarations = parseDeclarations(styleMatch[2]);
    const existing = declarations.find((declaration) => declaration.property.toLowerCase() === property.toLowerCase());
    if (existing) {
      existing.property = property;
      existing.value = value;
    } else {
      declarations.push({ property, value });
    }
    const serialized = declarations
      .map((declaration) => `${declaration.property}: ${declaration.value}`)
      .join("; ");
    const replacement = ` style=${styleMatch[1]}${escapeHtmlAttribute(serialized)}${styleMatch[1]}`;
    editedTag = startTag.slice(0, styleMatch.index) + replacement + startTag.slice(styleMatch.index + styleMatch[0].length);
  } else {
    const closeLength = startTag.endsWith("/>") ? 2 : 1;
    const declaration = escapeHtmlAttribute(`${property}: ${value}`);
    editedTag = startTag.slice(0, -closeLength) + ` style="${declaration}"` + startTag.slice(-closeLength);
  }

  return source.slice(0, element.startTagStart) + editedTag + source.slice(element.startTagEnd);
}

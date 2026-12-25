import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { baseKeymap, setBlockType, toggleMark, wrapIn } from 'prosemirror-commands';
import { keymap } from 'prosemirror-keymap';
import { history, redo, undo } from 'prosemirror-history';
import { liftListItem, sinkListItem, splitListItem, wrapInList } from 'prosemirror-schema-list';
import { checkVisual, documentToMarkdown, renderMarkdownPreview, sourceValue } from './markdown-format.mjs';

function elt(tag,attrs={},text='') {
  const node=document.createElement(tag);
  for(const [k,v] of Object.entries(attrs))node.setAttribute(k,v);
  node.textContent=text;
  return node;
}

// 与业务文件、IPC 无关。调用方使用 value、readOnly 与 input 事件。
class MarkdownEditor extends HTMLElement {
  #value='';
  #base='';
  #initial;
  #view;
  #mode;
  #readOnly=false;
  #source;
  #host;
  #toolbar;
  #status;
  #visualButton;
  #sourceButton;
  #previewButton;
  #preview;
  #tools=[];

  connectedCallback() {
    if(!this.#source){
      const label=this.getAttribute('editor-label')||'Markdown 内容';
      this.#visualButton=elt('button',{type:'button','data-md-mode':'visual'},'可视化');
      this.#sourceButton=elt('button',{type:'button','data-md-mode':'source'},'Markdown 源码');
      this.#visualButton.onclick=()=>{if(!this.#readOnly)this.#showVisual(this.value,true);};
      this.#sourceButton.onclick=()=>{if(!this.#readOnly){this.#showSource(this.value);this.#source.focus();}};
      this.#previewButton=elt('button',{type:'button','data-md-mode':'preview'},'只读预览');
      this.#previewButton.onclick=()=>{
        if(this.#readOnly||this.#mode==='preview')return;
        this.#showPreview(this.value,true);
      };
      const modes=elt('div',{class:'markdown-modes',role:'group','aria-label':'编辑模式'});
      modes.append(this.#previewButton,this.#visualButton,this.#sourceButton);
      this.#toolbar=elt('div',{class:'markdown-toolbar',role:'group','aria-label':'Markdown 格式'});
      this.#status=elt('p',{class:'markdown-help',role:'status'});
      this.#source=elt('textarea',{'aria-label':label+'（源码）',rows:'14',spellcheck:'false','data-md-source':''});
      this.#source.oninput=e=>{
        e.stopPropagation();
        this.#changed();
      };
      this.#host=elt('div',{class:'markdown-visual'});
      this.#preview=elt('div',{class:'markdown-preview',tabindex:'0','aria-label':label+'（只读预览）'});
      const controls=elt('div',{class:'markdown-controls'});
      controls.append(modes,this.#toolbar);
      this.append(controls,this.#status,this.#host,this.#source,this.#preview);
    }
    this.#showPreview(this.#value);
  }
  disconnectedCallback() {
    this.#value=this.value;
    this.#destroyView();
  }
  get mode(){return this.#mode;}
  get value(){
    if(this.#mode==='visual' && this.#view){
      const doc=this.#view.state.doc;
      return doc.eq(this.#initial)?this.#base:sourceValue(this.#base,documentToMarkdown(doc));
    }
    if(this.#mode==='preview')return this.#base;
    if(this.#mode==='source')return sourceValue(this.#base,this.#source.value);
    return this.#value;
  }
  set value(text){
    if(typeof text!=='string')throw new TypeError('Markdown value 必须是字符串');
    this.#value=text;
    if(this.isConnected && this.#source)this.#showPreview(text);
  }
  get readOnly(){return this.#readOnly;}
  set readOnly(value){this.#readOnly=Boolean(value);this.#syncControls();}

  #changed(){this.dispatchEvent(new Event('input',{bubbles:true}));}
  #destroyView(){this.#view?.destroy();this.#view=undefined;}
  #syncControls(){
    if(!this.#source)return;
    this.#source.readOnly=this.#readOnly;
    for(const node of [this.#visualButton,this.#sourceButton,this.#previewButton,...this.#tools])node.disabled=this.#readOnly;
    this.#view?.setProps({editable:()=>!this.#readOnly});
  }
  #setMode(mode){
    this.#mode=mode;
    this.#visualButton.setAttribute('aria-pressed',String(mode==='visual'));
    this.#sourceButton.setAttribute('aria-pressed',String(mode==='source'));
    this.#previewButton.setAttribute('aria-pressed',String(mode==='preview'));
    this.#preview.hidden=mode!=='preview';
    this.#host.hidden=this.#toolbar.hidden=mode!=='visual';
    this.#source.hidden=mode!=='source';
    this.dataset.mode=mode;
    this.#syncControls();
  }
  #showPreview(text,focus=false){
    if(focus&&this.#mode==='preview')return;
    this.#destroyView();
    this.#base=text;
    this.#preview.innerHTML=renderMarkdownPreview(text);
    this.#status.textContent='只读预览，不打开链接、不加载图片，也不执行 HTML。';
    this.#setMode('preview');
    if(focus)this.#preview.focus();
  }
  #showSource(text,reason){
    if(this.#mode==='source' && !reason)return;
    this.#destroyView();
    this.#base=text;
    this.#source.value=text;
    this.#status.textContent=reason?'包含'+reason+'，为避免改坏格式，保留在源码模式。':'编辑 Markdown 源码；切换模式不会写入文件。';
    this.#setMode('source');
  }
  #showVisual(text,focus=false){
    if(focus&&this.#mode==='visual')return;
    let result;
    try{result=checkVisual(text);}catch{result={reason:'无法解析的 Markdown 结构'};}
    if(result.reason){this.#showSource(text,result.reason);if(focus)this.#source.focus();return;}
    this.#destroyView();
    this.#base=text;
    this.#host.scrollTop=0;
    const doc=this.#initial=result.doc;
    const {nodes,marks}=doc.type.schema;
    const listKeys={Enter:splitListItem(nodes.list_item),Tab:sinkListItem(nodes.list_item),'Shift-Tab':liftListItem(nodes.list_item)};
    const shortcuts={'Mod-b':toggleMark(marks.strong),'Mod-i':toggleMark(marks.em),'Mod-z':undo,'Mod-Shift-z':redo,'Mod-y':redo,...listKeys};
    this.#view=new EditorView(this.#host,{
      state:EditorState.create({doc,plugins:[history(),keymap(shortcuts),keymap(baseKeymap)]}),
      attributes:{role:'textbox','aria-label':this.getAttribute('editor-label')||'Markdown 内容','aria-multiline':'true'},
      handleDOMEvents:{click:(_view,event)=>{if(event.target.closest?.('a')){event.preventDefault();return true;}return false;}},
      nodeViews:{image:node=>({dom:elt('span',{class:'markdown-image-label'},'图片：'+(node.attrs.alt||node.attrs.src))})},
      dispatchTransaction:tr=>{
        const view=this.#view;
        view.updateState(view.state.apply(tr));
        if(tr.docChanged)this.#changed();
      }
    });
    this.#tools=[
      ['正文',setBlockType(nodes.paragraph)],['一级标题',setBlockType(nodes.heading,{level:1})],
      ['二级标题',setBlockType(nodes.heading,{level:2})],['粗体',shortcuts['Mod-b']],['斜体',shortcuts['Mod-i']],
      ['行内代码',toggleMark(marks.code)],['代码块',setBlockType(nodes.code_block)],
      ['无序列表',wrapInList(nodes.bullet_list)],['有序列表',wrapInList(nodes.ordered_list)],
      ['引用',wrapIn(nodes.blockquote)],['撤销',undo],['重做',redo]
    ].map(([label,command])=>{
      const b=elt('button',{type:'button'},label);
      b.onmousedown=e=>e.preventDefault();
      b.onclick=()=>{const view=this.#view;if(!this.#readOnly){command(view.state,view.dispatch);view.focus();}};
      return b;
    });
    this.#toolbar.replaceChildren(...this.#tools);
    this.#status.textContent='可直接编辑排版后的内容；修改后保存可能规范化 Markdown 写法。';
    this.#setMode('visual');
    if(focus)this.#view.focus();
  }
}
customElements.define('markdown-editor',MarkdownEditor);

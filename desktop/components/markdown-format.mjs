import MarkdownIt from 'markdown-it';
import { Schema } from 'prosemirror-model';
import { MarkdownParser, MarkdownSerializer, schema as baseSchema } from 'prosemirror-markdown';

const baseNodes=baseSchema.spec.nodes.toObject();
const baseMarks=baseSchema.spec.marks.toObject();
const alignAttrs={align:{default:null}};
const textAlign=dom=>(dom.style.textAlign||dom.getAttribute('align')||'').toLowerCase()||null;

const schema=new Schema({
  nodes:{
    ...baseNodes,
    table:{
      content:'table_row+',
      group:'block',
      defining:true,
      parseDOM:[{tag:'table'}],
      toDOM(){return ['table',['tbody',0]];}
    },
    table_row:{
      content:'(table_header | table_cell)+',
      parseDOM:[{tag:'tr'}],
      toDOM(){return ['tr',0];}
    },
    table_header:{
      attrs:alignAttrs,
      content:'inline*',
      parseDOM:[{tag:'th',getAttrs:dom=>({align:textAlign(dom)})}],
      toDOM(node){return ['th',node.attrs.align?{style:'text-align:'+node.attrs.align}:{},0];}
    },
    table_cell:{
      attrs:alignAttrs,
      content:'inline*',
      parseDOM:[{tag:'td',getAttrs:dom=>({align:textAlign(dom)})}],
      toDOM(node){return ['td',node.attrs.align?{style:'text-align:'+node.attrs.align}:{},0];}
    }
  },
  marks:baseMarks
});

const tokenizer=new MarkdownIt({html:true});
function listIsTight(tokens,i){
  while(++i<tokens.length)if(tokens[i].type!=='list_item_open')return tokens[i].hidden;
  return false;
}
function alignFromToken(tok){
  const match=/text-align\s*:\s*(left|center|right)/.exec(tok.attrGet('style')||'');
  return match?match[1]:null;
}

const parser=new MarkdownParser(schema,tokenizer,{
  blockquote:{block:'blockquote'},
  paragraph:{block:'paragraph'},
  list_item:{block:'list_item'},
  bullet_list:{block:'bullet_list',getAttrs:(_,tokens,i)=>({tight:listIsTight(tokens,i)})},
  ordered_list:{block:'ordered_list',getAttrs:(tok,tokens,i)=>({order:+tok.attrGet('start')||1,tight:listIsTight(tokens,i)})},
  heading:{block:'heading',getAttrs:tok=>({level:+tok.tag.slice(1)})},
  code_block:{block:'code_block',noCloseToken:true},
  fence:{block:'code_block',getAttrs:tok=>({params:tok.info||''}),noCloseToken:true},
  hr:{node:'horizontal_rule'},
  image:{node:'image',getAttrs:tok=>({src:tok.attrGet('src'),title:tok.attrGet('title')||null,alt:tok.children[0]&&tok.children[0].content||null})},
  hardbreak:{node:'hard_break'},
  html_inline:{node:'hard_break'},
  em:{mark:'em'},
  strong:{mark:'strong'},
  link:{mark:'link',getAttrs:tok=>({href:tok.attrGet('href'),title:tok.attrGet('title')||null})},
  code_inline:{mark:'code',noCloseToken:true},
  table:{block:'table'},
  tr:{block:'table_row'},
  th:{block:'table_header',getAttrs:tok=>({align:alignFromToken(tok)})},
  td:{block:'table_cell',getAttrs:tok=>({align:alignFromToken(tok)})},
  thead:{ignore:true},
  tbody:{ignore:true}
});

const escapePipes=text=>text.replace(/(\\*)\|/g,(match,slashes)=>slashes.length%2===0?slashes+'\\|':match);
function cellText(state,cell){
  const start=state.out.length;
  const closed=state.closed;
  const startOfLine=state.startOfLine;
  const inAutolink=state.inAutolink;
  const hardBreak=state.nodes.hard_break;
  state.closed=null;
  state.startOfLine=false;
  state.nodes.hard_break=nodeState=>nodeState.write('<br>');
  try{
    state.renderInline(cell,false);
    return escapePipes(state.out.slice(start).replace(/\n$/,'').trim());
  }finally{
    state.nodes.hard_break=hardBreak;
    state.out=state.out.slice(0,start);
    state.closed=closed;
    state.startOfLine=startOfLine;
    state.inAutolink=inAutolink;
  }
}
const alignMarker=align=>({left:':---',center:':---:',right:'---:'}[align]||'---');

const serializer=new MarkdownSerializer({
  blockquote(state,node){state.wrapBlock('> ',null,node,()=>state.renderContent(node));},
  code_block(state,node){
    const backticks=node.textContent.match(/`{3,}/gm);
    const fence=backticks?(backticks.sort().slice(-1)[0]+'`'):'```';
    state.write(fence+(node.attrs.params||'')+'\n');
    state.text(node.textContent,false);
    state.write('\n');
    state.write(fence);
    state.closeBlock(node);
  },
  heading(state,node){state.write(state.repeat('#',node.attrs.level)+' ');state.renderInline(node,false);state.closeBlock(node);},
  horizontal_rule(state,node){state.write(node.attrs.markup||'---');state.closeBlock(node);},
  bullet_list(state,node){state.renderList(node,'  ',()=>(node.attrs.bullet||'*')+' ');},
  ordered_list(state,node){
    const start=node.attrs.order??1;
    const maxW=String(start+node.childCount-1).length;
    const space=state.repeat(' ',maxW+2);
    state.renderList(node,space,i=>{
      const nStr=String(start+i);
      return state.repeat(' ',maxW-nStr.length)+nStr+'. ';
    });
  },
  list_item(state,node){state.renderContent(node);},
  paragraph(state,node){state.renderInline(node);state.closeBlock(node);},
  image(state,node){
    state.write('!['+state.esc(node.attrs.alt||'')+']('+node.attrs.src.replace(/[\(\)]/g,'\\$&')+
      (node.attrs.title?' "'+node.attrs.title.replace(/"/g,'\\"')+'"':'')+')');
  },
  hard_break(state,node,parent,index){
    for(let i=index+1;i<parent.childCount;i++)if(parent.child(i).type!==node.type){state.write('\\\n');return;}
  },
  text(state,node){state.text(node.text,!state.inAutolink);},
  table(state,node){
    const rows=[];
    node.forEach(row=>{
      const cells=[];
      let header=false;
      row.forEach((cell,_,index)=>{
        if(index===0)header=cell.type.name==='table_header';
        cells.push(cellText(state,cell));
      });
      rows.push({header,cells});
    });
    const lines=[];
    rows.forEach((row,index)=>{
      lines.push('| '+row.cells.join(' | ')+' |');
      if(row.header||index===0){
        const aligns=[];
        node.child(index).forEach(cell=>aligns.push(alignMarker(cell.attrs.align)));
        lines.push('| '+aligns.join(' | ')+' |');
      }
    });
    state.write(lines.join('\n'));
    state.closeBlock(node);
  }
},{
  em:{open:'*',close:'*',mixable:true,expelEnclosingWhitespace:true},
  strong:{open:'**',close:'**',mixable:true,expelEnclosingWhitespace:true},
  link:{
    open(state,mark,parent,index){
      state.inAutolink=isPlainURL(mark,parent,index);
      return state.inAutolink?'<':'[';
    },
    close(state,mark,parent,index){
      const inAutolink=state.inAutolink;
      state.inAutolink=undefined;
      return inAutolink?'>':']('+mark.attrs.href.replace(/[\(\)"]/g,'\\$&')+(mark.attrs.title?' "'+mark.attrs.title.replace(/"/g,'\\"')+'"':'')+')';
    },
    mixable:true
  },
  code:{
    open(_state,_mark,parent,index){return backticksFor(parent.child(index),-1);},
    close(_state,_mark,parent,index){return backticksFor(parent.child(index-1),1);},
    escape:false
  }
});

function backticksFor(node,side){
  const ticks=/`+/g;let m,len=0;
  if(node.isText)while(m=ticks.exec(node.text))len=Math.max(len,m[0].length);
  let result=len>0&&side>0?' `':'`';
  for(let i=0;i<len;i++)result+='`';
  if(len>0&&side<0)result+=' ';
  return result;
}
function isPlainURL(link,parent,index){
  if(link.attrs.title||!/^\w+:/.test(link.attrs.href))return false;
  const content=parent.child(index);
  if(!content.isText||content.text!==link.attrs.href||content.marks[content.marks.length-1]!==link)return false;
  return index===parent.childCount-1||!link.isInSet(parent.child(index+1).marks);
}

export const markdownToDocument=text=>parser.parse(text);
export const documentToMarkdown=doc=>serializer.serialize(doc);
const detector=new MarkdownIt({html:true});
const preview=new MarkdownIt({html:false});
preview.renderer.rules.link_open=()=>'<span class="markdown-preview-link">';
preview.renderer.rules.link_close=()=>'</span>';
preview.renderer.rules.image=(tokens,index)=>'<span>'+preview.utils.escapeHtml('图片：'+tokens[index].content)+'</span>';
export const renderMarkdownPreview=text=>preview.render(text);
const unsupported=new Map([
  ['html_block','HTML 或注释'],['html_inline','HTML 或注释'],
  ['s_open','删除线扩展'],['image','图片']
]);
const inlineBreak=/^<br\s*\/?>$/i;

// 不认识的结构不交给可视化编辑器重写；源码始终可以原样编辑。
export function checkVisual(text) {
  if(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.test(text))return {reason:'文档头元数据'};
  const env={};
  const tokens=detector.parse(text,env);
  if(Object.keys(env.references??{}).length)return {reason:'引用式链接定义'};
  const inspect=tokens=>{
    for(const token of tokens){
      if(token.type==='html_inline'&&inlineBreak.test(token.content))continue;
      if(unsupported.has(token.type))return unsupported.get(token.type);
      if(token.type==='inline' && /^\[[ xX]\]\s/.test(token.content))return '任务清单';
      if(token.children){const reason=inspect(token.children);if(reason)return reason;}
    }
    return null;
  };
  const reason=inspect(tokens);
  if(reason)return {reason};
  const doc=markdownToDocument(text);
  if(!markdownToDocument(documentToMarkdown(doc)).eq(doc))return {reason:'暂不能无损转换的 Markdown 结构'};
  return {doc};
}

// textarea 将换行折叠为 LF，无编辑时返回磁盘原文；CRLF 文件编辑后仍用 CRLF。
export function sourceValue(base,edited) {
  if(base.replace(/\r\n?/g,'\n')===edited)return base;
  return base.includes('\r\n')&&!base.replaceAll('\r\n','').includes('\n')?edited.replaceAll('\n','\r\n'):edited;
}

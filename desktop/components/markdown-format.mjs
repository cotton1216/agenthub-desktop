import MarkdownIt from 'markdown-it';
import { defaultMarkdownParser, defaultMarkdownSerializer } from 'prosemirror-markdown';

export const markdownToDocument=text=>defaultMarkdownParser.parse(text);
export const documentToMarkdown=doc=>defaultMarkdownSerializer.serialize(doc);
const detector=new MarkdownIt({html:true});
const preview=new MarkdownIt({html:false});
preview.renderer.rules.link_open=()=>'<span class="markdown-preview-link">';
preview.renderer.rules.link_close=()=>'</span>';
preview.renderer.rules.image=(tokens,index)=>'<span>'+preview.utils.escapeHtml('图片：'+tokens[index].content)+'</span>';
export const renderMarkdownPreview=text=>preview.render(text);
const unsupported=new Map([
  ['table_open','表格'],['html_block','HTML 或注释'],['html_inline','HTML 或注释'],
  ['s_open','删除线扩展'],['image','图片']
]);

// 不认识的结构不交给可视化编辑器重写；源码始终可以原样编辑。
export function checkVisual(text) {
  if(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.test(text))return {reason:'文档头元数据'};
  const env={};
  const tokens=detector.parse(text,env);
  if(Object.keys(env.references??{}).length)return {reason:'引用式链接定义'};
  const inspect=tokens=>{
    for(const token of tokens){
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

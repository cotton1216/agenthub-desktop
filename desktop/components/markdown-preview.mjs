import MarkdownIt from 'markdown-it';

function createPreview(options = {}) {
  const preview = new MarkdownIt({ html: false, ...options });
  preview.renderer.rules.link_open = () => '<span class="markdown-preview-link">';
  preview.renderer.rules.link_close = () => '</span>';
  preview.renderer.rules.image = (tokens, index) => '<span>' + preview.utils.escapeHtml('图片：' + tokens[index].content) + '</span>';
  return preview;
}

const preview = createPreview();
const messagePreview = createPreview({ breaks: true });

export const renderMarkdownPreview = text => preview.render(text ?? '');
export const renderMarkdownMessage = text => messagePreview.render(text ?? '');
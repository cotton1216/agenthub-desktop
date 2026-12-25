export const $ = id => document.getElementById(id);

export const make = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};

export const btn = (text, fn) => {
  const button = make('button', text);
  button.type = 'button';
  button.onclick = fn;
  return button;
};

export const timestamp = at => new Date(at).toLocaleString();
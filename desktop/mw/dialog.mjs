import { $, make, btn } from './dom.mjs';
import { call } from './api.mjs';
import { app } from './app-state.mjs';

export function fields(title, definitions, submit, { values = {}, submitLabel = '确认', afterSubmit = null } = {}) {
  const dialog = $('mwDialog');
  const form = $('mwForm');
  $('mwDialogTitle').textContent = title;
  const feedback = make('p', '', 'notice');
  feedback.hidden = true;
  feedback.setAttribute('role', 'status');
  form.replaceChildren(feedback);

  const markdown = new Map();
  const multiple = [];

  for (const [name, label, options] of definitions) {
    if (options?.paths || options?.items) {
      const group = make('fieldset', '', 'mw-long mw-path-options');
      group.append(make('legend', label));
      const items = options.items ?? options.paths.map(path => [path, path]);
      for (const [value, text] of items) {
        const row = make('label', text);
        const checkbox = make('input');
        checkbox.type = 'checkbox';
        checkbox.name = name;
        checkbox.value = value;
        checkbox.checked = options.selected ? options.selected.includes(value) : true;
        row.prepend(checkbox);
        group.append(row);
      }
      multiple.push(name);
      form.append(group);
      continue;
    }

    const field = make('label', label, ['long', 'root', 'dir', 'markdown', 'readonly', 'prompt'].includes(options) ? 'mw-long' : '');
    let control;
    if (Array.isArray(options)) {
      control = make('select');
      for (const [value, text] of options) {
        const option = make('option', text);
        option.value = value;
        control.append(option);
      }
    } else if (options === 'markdown') {
      control = make('markdown-editor');
      control.setAttribute('name', name);
      control.setAttribute('editor-label', label);
      markdown.set(name, control);
    } else if (options === 'long' || options === 'readonly' || options === 'prompt') {
      control = make('textarea');
      control.rows = options === 'prompt' ? 14 : 4;
      control.maxLength = options === 'prompt' ? 8000 : name === 'text' ? 80000 : 3000;
      control.readOnly = options === 'readonly' || options === 'prompt';
    } else if (options === 'root') {
      control = make('input');
      control.readOnly = true;
      control.placeholder = '尚未选择根目录';
    } else if (options === 'dir') {
      control = make('input');
      control.maxLength = 1024;
      control.placeholder = '本机绝对路径';
    } else {
      control = make('input');
      control.maxLength = 120;
    }
    if (Object.hasOwn(values, name)) control.value = values[name];
    control.name = name;
    control.required = !Array.isArray(options) || /^请选择/.test(options[0]?.[1] ?? '');
    field.append(control);
    if (options === 'root') {
      field.append(btn('选择根目录…', async () => {
        try {
          const path = await call('mwChooseRoot');
          if (path) control.value = path;
        } catch (error) {
          feedback.hidden = false;
          feedback.textContent = error.message;
        }
      }));
    }
    if (options === 'dir') {
      field.append(btn('选择目录…', async () => {
        try {
          const path = await call('mwChooseCliDir');
          if (path) control.value = path;
        } catch (error) {
          feedback.hidden = false;
          feedback.textContent = error.message;
        }
      }));
    }
    form.append(field);
  }

  const save = make('button', submitLabel);
  save.type = 'submit';
  $('mwFooter').replaceChildren(save);
  save.setAttribute('form', 'mwForm');
  form.onsubmit = async event => {
    event.preventDefault();
    if (app.busy) return;
    app.busy = true;
    feedback.hidden = true;
    save.disabled = true;
    try {
      const formData = new FormData(form);
      const data = Object.fromEntries(formData);
      for (const [name, editor] of markdown) data[name] = editor.value;
      for (const name of multiple) data[name] = formData.getAll(name);
      const result = await submit(data);
      dialog.close();
      afterSubmit?.(result);
    } catch (error) {
      feedback.hidden = false;
      feedback.textContent = error.message;
    } finally {
      app.busy = false;
      save.disabled = false;
    }
  };
  dialog.showModal();
}
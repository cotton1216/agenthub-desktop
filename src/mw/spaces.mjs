import { randomUUID } from 'node:crypto';
import { required } from '../store.mjs';
import { scanProjects } from '../project-index.mjs';

export function createSpaces(ctx) {
  const { all, one, write, tx, space, snapshot, bindRoot } = ctx;
  const autoIndex = id => {
    const item = space(id);
    if (!item.root) return snapshot(id);
    let result;
    try { result = scanProjects(item.root); }
    catch { return snapshot(id); }
    const existing = new Set([
      ...all('SELECT path FROM mw_directory WHERE space=?', id),
      ...all('SELECT path FROM mw_directory_skip WHERE space=?', id),
    ].map(row => row.path));
    const paths = result.paths.filter(path => path !== item.root && !existing.has(path)).slice(0, 100);
    if (!paths.length) return snapshot(id);
    return tx(() => {
      for (const path of paths) write('INSERT OR IGNORE INTO mw_directory VALUES (?,?)', id, path);
      return snapshot(id);
    });
  };
  return {
    autoIndex,
    list: () => all('SELECT * FROM mw_space ORDER BY rowid DESC'),
    get: snapshot,
    create(data) {
      return tx(() => {
        const id = randomUUID();
        write('INSERT INTO mw_space VALUES (?,?,?)', id, required(data?.name, '项目集名称'), '');
        bindRoot(id, data?.root);
        return snapshot(id);
      });
    },
    root(data) {
      return tx(() => {
        bindRoot(data?.id, data?.root);
        return snapshot(data.id);
      });
    },
    directory(id, path) {
      const item = space(id);
      if (path !== item.root) {
        write('INSERT OR IGNORE INTO mw_directory VALUES (?,?)', id, path);
        write('DELETE FROM mw_directory_skip WHERE space=? AND path=?', id, path);
      }
      return snapshot(id);
    },
    index(data) {
      const { id, root } = space(data?.id);
      return tx(() => {
        if (data.old && !one('SELECT path FROM mw_directory WHERE space=? AND path=?', id, data.old)) throw ctx.missing();
        if (data.old && data.old !== root) {
          write('DELETE FROM mw_directory WHERE space=? AND path=?', id, data.old);
          write('INSERT OR IGNORE INTO mw_directory_skip VALUES (?,?)', id, data.old);
        }
        for (const path of data.paths) {
          if (path === root) continue;
          write('DELETE FROM mw_directory_skip WHERE space=? AND path=?', id, path);
          write('INSERT OR IGNORE INTO mw_directory VALUES (?,?)', id, path);
        }
        return snapshot(id);
      });
    },
  };
}
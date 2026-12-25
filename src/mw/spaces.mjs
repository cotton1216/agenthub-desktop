import { randomUUID } from 'node:crypto';
import { required } from '../store.mjs';

export function createSpaces(ctx) {
  const { all, one, write, tx, space, snapshot, bindRoot } = ctx;
  return {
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
      space(id);
      write('INSERT OR IGNORE INTO mw_directory VALUES (?,?)', id, path);
      return snapshot(id);
    },
    index(data) {
      const { id } = space(data?.id);
      return tx(() => {
        if (data.old && !one('SELECT path FROM mw_directory WHERE space=? AND path=?', id, data.old)) throw ctx.missing();
        if (data.old) write('DELETE FROM mw_directory WHERE space=? AND path=?', id, data.old);
        for (const path of data.paths) write('INSERT OR IGNORE INTO mw_directory VALUES (?,?)', id, path);
        return snapshot(id);
      });
    },
  };
}
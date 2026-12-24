export type Entry = Record<string, unknown>;
export interface Journal {
  read(owner: string, kind: string, key: string): Promise<Entry>;
  write(owner: string, kind: string, key: string, value: Entry): Promise<void>;
}
// The single-server deployment injects a durable adapter at boot.
const local = new Map<string, Entry>();
export const journal: Journal = {
  async read(u, k, i) {
    return local.get(`${u}/${k}/${i}`) ?? {};
  },
  async write(u, k, i, v) {
    local.set(`${u}/${k}/${i}`, v);
  },
};

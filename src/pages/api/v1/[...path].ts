import type { NextApiRequest, NextApiResponse } from 'next';
export const config = { api: { bodyParser: false, externalResolver: true } };
type Handler = (req: NextApiRequest, res: NextApiResponse) => void;
let server: Promise<Handler> | undefined;
export default async function api(req: NextApiRequest, res: NextApiResponse) {
  const load = process.getBuiltinModule('module')!.createRequire(process.cwd() + '/next.config.ts');
  server ??= load('./.local-data/api.cjs').createApi() as Promise<Handler>;
  const handle = await server;
  // Express supplies its own request getters and response methods.
  for (const key of ['query', 'cookies', 'body']) Reflect.deleteProperty(req, key);
  for (const key of ['status', 'send', 'json', 'redirect']) Reflect.deleteProperty(res, key);
  handle(req, res);
}

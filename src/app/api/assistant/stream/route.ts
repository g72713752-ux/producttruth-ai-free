import { POST as streamAssistant } from '@/app/api/assistant/stream/route';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: Request) {
  return streamAssistant(request);
}

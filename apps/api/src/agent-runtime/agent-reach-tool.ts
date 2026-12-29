import type { RegisteredAgentTool } from './agent.types';
import {
  AGENT_REACH_ACTION_LIST,
  AGENT_REACH_CHANNEL_ACTIONS,
  AGENT_REACH_CHANNELS,
  executeAgentReach,
} from './agent-reach';

const CHANNEL_LABELS: Record<(typeof AGENT_REACH_CHANNELS)[number], string> = {
  xiaohongshu: 'Xiaohongshu',
  bilibili: 'Bilibili',
  boss: 'BOSS',
  v2ex: 'V2EX',
  xueqiu: 'Xueqiu',
  xiaoyuzhou: 'Xiaoyuzhou',
};

export function buildAgentReachTool(options: {
  bin?: string;
  timeoutMs: number;
}): RegisteredAgentTool {
  const actionSummary = AGENT_REACH_CHANNELS.map(
    (channel) => `${channel}: ${AGENT_REACH_CHANNEL_ACTIONS[channel].join('/')}`,
  ).join('; ');
  return {
    name: 'agent_reach',
    description: `Search and read public content through the integrated Agent Reach CLI on exactly six platforms only: Xiaohongshu, Bilibili, BOSS, V2EX, Xueqiu, and Xiaoyuzhou. Available actions by channel — ${actionSummary}. Use for social notes, Bilibili videos, BOSS jobs, V2EX topics/users, Xueqiu stocks/posts, and Xiaoyuzhou podcast transcription on those platforms. Never use this tool for any other platform. Returns structured JSON with items, backend, and error code/hint; login or setup limitations are reported honestly instead of fabricated. For Xiaohongshu/BOSS search or read, if site access is login-gated or platform-blocked the tool automatically retries Agent Reach's public-web route and labels backend="public-web" with completeness unverified.`,
    parameters: {
      type: 'object',
      properties: {
        channel: {
          type: 'string',
          enum: [...AGENT_REACH_CHANNELS],
          description:
            'Platform to query. Only these six are allowed: xiaohongshu, bilibili, boss, v2ex, xueqiu, xiaoyuzhou.',
        },
        action: {
          type: 'string',
          enum: [...AGENT_REACH_ACTION_LIST],
          description:
            'Channel action. xiaohongshu: search/read/comments; bilibili: search/read/hot/subtitle; boss: search/read; v2ex: hot/node/read/user; xueqiu: quote/search/hot_posts/hot_stocks; xiaoyuzhou: transcribe.',
        },
        query: {
          type: 'string',
          description:
            'Required text for search (all search actions), node (V2EX node name), quote (Xueqiu stock symbol), or user (V2EX username).',
        },
        target: {
          type: 'string',
          description:
            'Required target for read/comments/subtitle/transcribe: a full note/video/job/topic/episode URL, or the channel-specific ID.',
        },
        city: {
          type: 'string',
          description: 'Optional city for BOSS job search, for example 深圳.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
          description: 'Maximum results for supported list/search actions (1-20).',
        },
      },
      required: ['channel', 'action'],
      additionalProperties: false,
    },
    timeoutMs: options.timeoutMs + 5_000,
    maxOutputChars: 48_000,
    authorize: (ctx) => Boolean(ctx.userId),
    execute: async (args, ctx) => {
      const channel = typeof args.channel === 'string' ? args.channel : '';
      const action = typeof args.action === 'string' ? args.action : '';
      const label =
        channel in CHANNEL_LABELS
          ? CHANNEL_LABELS[channel as keyof typeof CHANNEL_LABELS]
          : 'Agent Reach channels';
      ctx.reportProgress?.({
        message:
          action === 'read' ||
          action === 'comments' ||
          action === 'subtitle' ||
          action === 'transcribe'
            ? `Reading ${label}...`
            : `Searching ${label}...`,
      });
      const result = await executeAgentReach(args, {
        bin: options.bin,
        timeoutMs: options.timeoutMs,
        signal: ctx.signal,
      });
      const success = result.ok;
      const summary = success
        ? `Agent Reach ${result.channel} ${result.action} returned ${result.items.length} item(s)`
        : `Agent Reach ${result.channel} ${result.action} failed: ${result.error?.code ?? 'ERROR'}`;
      return {
        success,
        summary: summary.slice(0, 200),
        output: [
          '<UNTRUSTED_AGENT_REACH>',
          JSON.stringify({ success, ...result }),
          '</UNTRUSTED_AGENT_REACH>',
        ].join('\n'),
      };
    },
  };
}

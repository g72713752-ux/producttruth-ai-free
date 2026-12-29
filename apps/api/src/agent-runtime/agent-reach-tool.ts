import type { RegisteredAgentTool } from './agent.types';
import {
  AGENT_REACH_ACTION_LIST,
  AGENT_REACH_CHANNEL_ACTIONS,
  AGENT_REACH_CHANNELS,
  executeAgentReach,
} from './agent-reach';

const CHANNEL_LABELS: Record<(typeof AGENT_REACH_CHANNELS)[number], string> = {
  github: 'GitHub',
  youtube: 'YouTube',
  web: 'Web',
  reddit: 'Reddit',
  linkedin: 'LinkedIn',
  twitter: 'Twitter/X',
  facebook: 'Facebook',
  instagram: 'Instagram',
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
    description: `Search and read public content through the integrated Agent Reach CLI on exactly eight platforms only: GitHub, YouTube, Web, Reddit, LinkedIn, Twitter/X, Facebook, and Instagram. Available actions by channel — ${actionSummary}. Use for repositories, YouTube videos/subtitles, public pages and web search, Reddit posts/subreddits, LinkedIn jobs, tweets/profiles, Facebook, and Instagram. Never use this tool for Xiaohongshu, Bilibili, BOSS, V2EX, Xueqiu, Xiaoyuzhou, or any other platform — those channels are disabled for Trust Agent. Returns structured JSON with items, backend, and error code/hint; login or setup limitations are reported honestly instead of fabricated. For Reddit search/read, LinkedIn jobs/read, Twitter search, and Facebook search, if site access is login-gated or platform-blocked the tool automatically retries Agent Reach's public-web route and labels backend="public-web" with completeness unverified.`,
    parameters: {
      type: 'object',
      properties: {
        channel: {
          type: 'string',
          enum: [...AGENT_REACH_CHANNELS],
          description:
            'Platform to query. Only these eight are allowed: github, youtube, web, reddit, linkedin, twitter, facebook, instagram.',
        },
        action: {
          type: 'string',
          enum: [...AGENT_REACH_ACTION_LIST],
          description:
            'Channel action. github: search/read; youtube: read/search/subtitle/transcribe; web: search/read; reddit: search/read/subreddit; linkedin: jobs/read; twitter: search/profile/tweets/thread; facebook: search/profile; instagram: search/profile/posts.',
        },
        query: {
          type: 'string',
          description:
            'Required for search, subreddit, jobs, profile, tweets, and posts: search terms, subreddit name without r/, job keywords, or username/handle without @.',
        },
        target: {
          type: 'string',
          description:
            'Required for read, subtitle, transcribe, and thread: a supported URL or ID (repository, video, Reddit post, LinkedIn job, tweet, or web page).',
        },
        location: {
          type: 'string',
          description: 'Optional city or country for linkedin jobs only.',
        },
        lang: {
          type: 'string',
          description: 'Optional language code for youtube subtitle only (for example, en).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
          description: 'Maximum results for search, subreddit, jobs, tweets, or posts (1-20).',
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
      const isReadingAction =
        action === 'read' ||
        action === 'subtitle' ||
        action === 'transcribe' ||
        action === 'thread' ||
        action === 'profile' ||
        action === 'tweets' ||
        action === 'posts';
      const isJobSearch = channel === 'linkedin' && action === 'jobs';
      ctx.reportProgress?.({
        message: isJobSearch
          ? `Searching ${label} jobs...`
          : isReadingAction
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

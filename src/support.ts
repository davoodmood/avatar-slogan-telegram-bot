import type { ChatConfig } from './product';

type SupportAnswer = {
  answer: string;
  matchedTopic: string;
};

type Topic = {
  id: string;
  keywords: ReadonlyArray<string>;
  render: (ctx: { chat?: ChatConfig | null }) => string;
};

const TOPICS: ReadonlyArray<Topic> = [
  {
    id: 'getting-started',
    keywords: ['start', 'setup', 'install', 'getting started', 'onboard', 'provision'],
    render: ({ chat }) =>
      [
        'Setup checklist:',
        '1) Add the bot to your group/supergroup or channel.',
        '2) Promote the bot to admin (recommended) so it can verify rights and read admin lists.',
        '3) Set `N8N_WEBHOOK_URL` (and optionally `N8N_WEBHOOK_SECRET`) on the bot host.',
        '4) Pick your vertical pack + tier via /pack.',
        '',
        chat ? `Current chat config:\n${chat.verticalPack} / ${chat.tier} (${chat.audience})` : undefined,
        '',
        'Common pitfall: if the bot is not admin, n8n will still receive events, but some context (admin list/permissions) may be missing.',
      ]
        .filter(Boolean)
        .join('\n'),
  },
  {
    id: 'events-not-firing',
    keywords: ['not firing', 'no events', 'webhook', 'n8n', 'trigger', 'doesnt work', 'does not work'],
    render: () =>
      [
        'If n8n is not receiving events, verify:',
        '- `N8N_WEBHOOK_URL` is set and reachable from the bot host',
        '- your n8n webhook path is correct and enabled',
        '- (optional) `N8N_WEBHOOK_SECRET` matches the n8n check of `x-n8n-secret`',
        '- the bot has admin rights (recommended) to enrich context',
        '',
        'Tip: add the bot, then promote it to admin to trigger both provisioning and rights verification events.',
      ].join('\n'),
  },
  {
    id: 'pack-and-tier',
    keywords: ['pack', 'tier', 'starter', 'pro', 'enterprise', 'franchise', 'fintech', 'healthcare', 'education', 'saas'],
    render: () =>
      [
        'Packs and tiers:',
        '- Packs: franchise | fintech | healthcare | saas-community | education',
        '- Tiers: starter | pro | enterprise',
        '',
        'Use:',
        '- /pack status',
        '- /pack set <pack> <tier>   (in a group/supergroup)',
        '- /pack set <chatId> <pack> <tier>   (in private chat; useful for channels)',
      ].join('\n'),
  },
  {
    id: 'channels-broadcast',
    keywords: ['channel', 'broadcast', 'post rights', 'posting', 'publish'],
    render: () =>
      [
        'Broadcast (channels) notes:',
        '- Telegram channels rarely allow “command messages” to be sent to the bot.',
        '- Configure channel pack/tier by DM: `/pack set <channelChatId> <pack> <tier>`.',
        '- Ensure the bot is admin and has permission to post (and optionally pin/edit) depending on your workflows.',
      ].join('\n'),
  },
];

function scoreTopic(topic: Topic, q: string): number {
  let score = 0;
  for (const k of topic.keywords) {
    if (q.includes(k)) score += 1;
  }
  return score;
}

export function answerSupportQuestion(question: string, ctx: { chat?: ChatConfig | null }): SupportAnswer {
  const q = question.trim().toLowerCase();
  if (!q) {
    return {
      matchedTopic: 'empty',
      answer: 'Ask me a question like: “events not firing”, “how do I set the pack?”, or “channel posting rights”.',
    };
  }

  let best: Topic | null = null;
  let bestScore = 0;
  for (const t of TOPICS) {
    const s = scoreTopic(t, q);
    if (s > bestScore) {
      best = t;
      bestScore = s;
    }
  }

  if (!best || bestScore === 0) {
    return {
      matchedTopic: 'fallback',
      answer:
        'I can help with setup, packs/tiers, channel vs group behavior, and n8n webhook troubleshooting.\n' +
        'Try: “getting started”, “events not firing”, or “set pack to fintech pro”.\n' +
        'If you want, re-ask with your chat type (group/supergroup/channel) and what you expect to happen.',
    };
  }

  return { matchedTopic: best.id, answer: best.render(ctx) };
}


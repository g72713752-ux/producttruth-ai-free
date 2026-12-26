import type { AgentStatusState } from './agent.types';

export interface ToolStatusMetadata {
  phase: string;
  label: string;
  displayName: string;
  completedText: string;
  failedText: string;
}

export const MAX_STATUS_TEXT_LENGTH = 50;
const FALLBACK_STATUS = 'Working on your request...';

const TOOL_STATUS: Record<string, ToolStatusMetadata> = {
  evidence: {
    phase: 'retrieve',
    label: 'Reading relevant reviews...',
    displayName: 'Evidence Retrieval',
    completedText: 'Evidence retrieved',
    failedText: 'Evidence retrieval failed',
  },
  session_search: {
    phase: 'search',
    label: 'Searching your conversations...',
    displayName: 'Conversation Search',
    completedText: 'Conversation search complete',
    failedText: 'Conversation search failed',
  },
  memory: {
    phase: 'memory',
    label: 'Updating your preferences...',
    displayName: 'Memory Update',
    completedText: 'Preference updated',
    failedText: 'Preference update failed',
  },
  list_products: {
    phase: 'retrieve',
    label: 'Checking your workspace...',
    displayName: 'Workspace Check',
    completedText: 'Workspace checked',
    failedText: 'Workspace check failed',
  },
  analyze_product: {
    phase: 'analyze',
    label: 'Analyzing the product...',
    displayName: 'Product Analysis',
    completedText: 'Product analysis complete',
    failedText: 'Product analysis failed',
  },
  search_evidence: {
    phase: 'retrieve',
    label: 'Checking review evidence...',
    displayName: 'Evidence Search',
    completedText: 'Evidence checked',
    failedText: 'Evidence check failed',
  },
  compare_products: {
    phase: 'compare',
    label: 'Comparing products...',
    displayName: 'Product Comparison',
    completedText: 'Comparison complete',
    failedText: 'Comparison failed',
  },
  search_products: {
    phase: 'search',
    label: 'Searching for products...',
    displayName: 'Product Search',
    completedText: 'Product search complete',
    failedText: 'Product search failed',
  },
  web_search: {
    phase: 'search',
    label: 'Searching the web...',
    displayName: 'Web Search',
    completedText: 'Search completed',
    failedText: 'Search failed',
  },
  browser_exec: {
    phase: 'read',
    label: 'Reading relevant websites...',
    displayName: 'Web Browsing',
    completedText: 'Sources read',
    failedText: 'Browsing failed',
  },
};

const FALLBACK_TOOL: ToolStatusMetadata = {
  phase: 'execute',
  label: 'Executing your tools...',
  displayName: 'Tool Operation',
  completedText: 'Operation completed',
  failedText: 'Operation failed',
};

const STEP_STATUS: Record<string, { phase: string; text: string }> = {
  CONTEXT_LOADING: { phase: 'understand', text: 'Understanding your request...' },
  INTENT_DETECTION: { phase: 'understand', text: 'Understanding your request...' },
  PLANNING: { phase: 'plan', text: 'Planning the best approach...' },
  TOOL_SELECTION: { phase: 'plan', text: 'Choosing the best tools...' },
  TOOL_EXECUTION: { phase: 'execute', text: 'Executing your tools...' },
  RESULT_INSPECTION: { phase: 'verify', text: 'Verifying the results...' },
  EVIDENCE_VALIDATION: { phase: 'verify', text: 'Verifying the evidence...' },
  RESPONSE_GENERATION: { phase: 'respond', text: 'Preparing your final answer...' },
  COMPLETED: { phase: 'complete', text: 'Completed' },
  CANCELLED: { phase: 'cancel', text: 'Stopped' },
  FAILED: { phase: 'error', text: 'Unable to complete the request' },
};

export function sanitizeStatusText(input: string, maxLength = MAX_STATUS_TEXT_LENGTH): string {
  if (typeof input !== 'string') return FALLBACK_STATUS;
  let text = Array.from(input)
    .map((char) => {
      const code = char.charCodeAt(0);
      return code < 32 || code === 127 ? ' ' : char;
    })
    .join('')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\b(?:sk|hf|ghp|github_pat)_[A-Za-z0-9_]+/g, '')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return FALLBACK_STATUS;
  if (maxLength > 1 && text.length > maxLength) {
    text = `${text.slice(0, maxLength - 1).trimEnd()}…`;
  }
  return text;
}

export function getToolStatus(toolName: string): ToolStatusMetadata {
  return TOOL_STATUS[toolName] ?? FALLBACK_TOOL;
}

export function statusForStep(state: string, label?: string): { phase: string; text: string } {
  const normalizedState = state.toUpperCase();
  if (normalizedState === 'TOOL_EXECUTION' && label) {
    const safe = sanitizeStatusText(label);
    if (/searching your previous conversations/i.test(label)) {
      return { phase: 'search', text: 'Searching your conversations...' };
    }
    if (/saving your preference/i.test(label)) {
      return { phase: 'memory', text: 'Saving your preference...' };
    }
    if (/searching \d+ nonempty lines/i.test(label)) {
      return { phase: 'file', text: 'Analyzing your uploaded file...' };
    }
    if (/retrieving/i.test(label)) {
      return { phase: 'retrieve', text: 'Reading relevant reviews...' };
    }
    return { phase: 'execute', text: safe };
  }
  return STEP_STATUS[normalizedState] ?? { phase: 'execute', text: FALLBACK_STATUS };
}

export function completedStatusText(phase: string, toolName?: string): string {
  if (toolName) {
    const meta = getToolStatus(toolName);
    return sanitizeStatusText(meta.completedText);
  }
  switch (phase) {
    case 'search':
      return 'Search completed';
    case 'retrieve':
      return 'Evidence retrieved';
    case 'read':
      return 'Sources read';
    case 'file':
      return 'File analyzed';
    case 'analyze':
      return 'Analysis completed';
    case 'compare':
      return 'Comparison complete';
    case 'verify':
      return 'Results verified';
    case 'memory':
      return 'Preference saved';
    case 'respond':
      return 'Answer ready';
    case 'complete':
      return 'Completed';
    default:
      return 'Operation completed';
  }
}

export function failedStatusText(phase: string, toolName?: string): string {
  if (toolName) return sanitizeStatusText(getToolStatus(toolName).failedText);
  if (phase === 'search') return 'Search failed';
  if (phase === 'retrieve') return 'Evidence retrieval failed';
  if (phase === 'read') return 'Reading sources failed';
  return 'Operation failed';
}

export function statusEventText(
  phase: string,
  state: AgentStatusState,
  toolName?: string,
  fallbackText?: string,
): string {
  if (state === 'completed') return completedStatusText(phase, toolName);
  if (state === 'failed') return failedStatusText(phase, toolName);
  if (state === 'cancelled') return 'Stopped';
  return sanitizeStatusText(fallbackText ?? getToolStatus(toolName ?? '').label);
}

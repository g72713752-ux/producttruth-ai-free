import type { AgentStatusState } from './agent.types';

export interface ToolStatusMetadata {
  phase: string;
  label: string;
  displayName: string;
  completedText: string;
  failedText: string;
}

export const MAX_STATUS_TEXT_LENGTH = 50;
const FALLBACK_STATUS = 'Operation update';

function humanizeToolName(toolName: string): string {
  const words = toolName
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase());
  return words.length ? words.join(' ') : 'Tool Operation';
}

const TOOL_STATUS: Record<string, ToolStatusMetadata> = {
  evidence: {
    phase: 'retrieve',
    label: 'Reading collected reviews...',
    displayName: 'Evidence Retrieval',
    completedText: 'Review evidence loaded',
    failedText: 'Review evidence loading failed',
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
    label: 'Saving your preference...',
    displayName: 'Preference Update',
    completedText: 'Preference saved',
    failedText: 'Preference update failed',
  },
  list_products: {
    phase: 'retrieve',
    label: 'Loading your product catalog...',
    displayName: 'Product Catalog',
    completedText: 'Product catalog loaded',
    failedText: 'Product catalog failed',
  },
  analyze_product: {
    phase: 'analyze',
    label: 'Analyzing product information...',
    displayName: 'Product Analysis',
    completedText: 'Product analysis complete',
    failedText: 'Product analysis failed',
  },
  product_analyzer: {
    phase: 'analyze',
    label: 'Analyzing product information...',
    displayName: 'Product Analysis',
    completedText: 'Product analysis complete',
    failedText: 'Product analysis failed',
  },
  search_evidence: {
    phase: 'retrieve',
    label: 'Extracting customer reviews...',
    displayName: 'Review Search',
    completedText: 'Customer reviews extracted',
    failedText: 'Review search failed',
  },
  review_extractor: {
    phase: 'retrieve',
    label: 'Extracting customer reviews...',
    displayName: 'Review Extraction',
    completedText: 'Customer reviews extracted',
    failedText: 'Review extraction failed',
  },
  compare_products: {
    phase: 'compare',
    label: 'Comparing available products...',
    displayName: 'Product Comparison',
    completedText: 'Comparison complete',
    failedText: 'Comparison failed',
  },
  comparison_engine: {
    phase: 'compare',
    label: 'Comparing available products...',
    displayName: 'Product Comparison',
    completedText: 'Comparison complete',
    failedText: 'Comparison failed',
  },
  search_products: {
    phase: 'search',
    label: 'Searching product listings...',
    displayName: 'Product Search',
    completedText: 'Product search complete',
    failedText: 'Product search failed',
  },
  browser_search: {
    phase: 'search',
    label: 'Searching product listings...',
    displayName: 'Product Search',
    completedText: 'Product search complete',
    failedText: 'Product search failed',
  },
  web_search: {
    phase: 'search',
    label: 'Searching the web...',
    displayName: 'Web Search',
    completedText: 'Web search complete',
    failedText: 'Web search failed',
  },
  agent_reach: {
    phase: 'search',
    label: 'Searching public sources...',
    displayName: 'Public Sources',
    completedText: 'Public source search complete',
    failedText: 'Public source search failed',
  },
  browser_exec: {
    phase: 'read',
    label: 'Opening relevant websites...',
    displayName: 'Web Browsing',
    completedText: 'Web pages reviewed',
    failedText: 'Web browsing failed',
  },
  browser_open: {
    phase: 'read',
    label: 'Opening relevant websites...',
    displayName: 'Web Browsing',
    completedText: 'Web pages reviewed',
    failedText: 'Opening web pages failed',
  },
  document_analysis: {
    phase: 'file',
    label: 'Analyzing your uploaded file...',
    displayName: 'Document Analysis',
    completedText: 'Document analyzed',
    failedText: 'Document analysis failed',
  },
  file_processor: {
    phase: 'file',
    label: 'Analyzing your uploaded file...',
    displayName: 'Document Analysis',
    completedText: 'Document analyzed',
    failedText: 'Document analysis failed',
  },
  document_generator: {
    phase: 'respond',
    label: 'Creating your research report...',
    displayName: 'Report Generation',
    completedText: 'Research report created',
    failedText: 'Report generation failed',
  },
  report_generator: {
    phase: 'respond',
    label: 'Creating your research report...',
    displayName: 'Report Generation',
    completedText: 'Research report created',
    failedText: 'Report generation failed',
  },
  code_executor: {
    phase: 'execute',
    label: 'Running your code...',
    displayName: 'Code Execution',
    completedText: 'Code execution complete',
    failedText: 'Code execution failed',
  },
  database_query: {
    phase: 'retrieve',
    label: 'Checking the database...',
    displayName: 'Database Query',
    completedText: 'Database query complete',
    failedText: 'Database query failed',
  },
  image_generator: {
    phase: 'generate',
    label: 'Generating your image...',
    displayName: 'Image Generation',
    completedText: 'Image generated',
    failedText: 'Image generation failed',
  },
  external_api: {
    phase: 'execute',
    label: 'Calling an external service...',
    displayName: 'External API',
    completedText: 'External request complete',
    failedText: 'External request failed',
  },
  background_job: {
    phase: 'execute',
    label: 'Running a background job...',
    displayName: 'Background Job',
    completedText: 'Background job complete',
    failedText: 'Background job failed',
  },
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
    .replace(/\bBearer\s+[A-Za-z0-9._-]+/gi, '')
    .replace(/\b(?:sk|hf|ghp|github_pat|pk|rk)[_-][A-Za-z0-9_-]+/g, '')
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
  const known = TOOL_STATUS[toolName];
  if (known) return known;
  const displayName = humanizeToolName(toolName);
  return {
    phase: 'execute',
    label: sanitizeStatusText(`Running ${displayName.toLowerCase()}...`),
    displayName,
    completedText: sanitizeStatusText(`${displayName} complete`),
    failedText: sanitizeStatusText(`${displayName} failed`),
  };
}

/**
 * Only maps an explicit operation label from a real execution step. Passive
 * workflow states return null so no placeholder "understanding/planning"
 * narration can ever be emitted.
 */
export function statusForStep(
  state: string,
  label?: string,
): { phase: string; text: string } | null {
  if (state.toUpperCase() !== 'TOOL_EXECUTION' || !label) return null;
  if (/searching your previous conversations/i.test(label)) {
    return { phase: 'search', text: 'Searching your conversations...' };
  }
  if (/saving your preference/i.test(label)) {
    return { phase: 'memory', text: 'Saving your preference...' };
  }
  if (/searching \d+ nonempty lines|analyzing \d+ document/i.test(label)) {
    return { phase: 'file', text: 'Analyzing your uploaded file...' };
  }
  if (/retrieving|extracting/i.test(label)) {
    return { phase: 'retrieve', text: 'Extracting customer reviews...' };
  }
  return { phase: 'execute', text: sanitizeStatusText(label) };
}

export function completedStatusText(phase: string, toolName?: string): string {
  if (toolName) {
    const meta = getToolStatus(toolName);
    return sanitizeStatusText(meta.completedText);
  }
  switch (phase) {
    case 'search':
      return 'Search complete';
    case 'retrieve':
      return 'Evidence loaded';
    case 'read':
      return 'Sources read';
    case 'file':
      return 'File analyzed';
    case 'analyze':
      return 'Analysis complete';
    case 'compare':
      return 'Comparison complete';
    case 'memory':
      return 'Preference saved';
    case 'respond':
      return 'Response ready';
    case 'complete':
      return 'Completed';
    default:
      return 'Operation complete';
  }
}

export function failedStatusText(phase: string, toolName?: string): string {
  if (toolName) return sanitizeStatusText(getToolStatus(toolName).failedText);
  if (phase === 'search') return 'Search failed';
  if (phase === 'retrieve') return 'Review retrieval failed';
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

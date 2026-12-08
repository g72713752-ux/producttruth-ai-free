import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  MarketplaceDiagnosticResult,
  StagehandDiagnosticsReport,
} from './diagnostics.types.js';

function formatMarketplaceSection(res: MarketplaceDiagnosticResult): string {
  const title = res.marketplace.toUpperCase();
  const lines: string[] = [
    `## ${title} Diagnostic Result: \`${res.status}\` (\`${res.verification_claim}\`)`,
    '',
    `- **Requested**: ${res.requested}`,
    `- **Execution Mode**: \`${res.execution_mode}\``,
    `- **Browser Provider**: \`${res.browser_provider}\``,
    `- **Input URL (Redacted)**: ${res.redacted_input_url ?? 'N/A'}`,
    `- **Final Landed URL (Redacted)**: ${res.final_landed_url_redacted ?? 'N/A'}`,
    `- **Final Page Title**: ${res.final_page_title ?? 'N/A'}`,
    `- **Product Identity**: ${res.detected_marketplace ?? 'N/A'} / ${res.external_product_id ?? 'N/A'}`,
    `- **Reviews**: extracted=${res.reviews_extracted_count}, validated=${res.reviews_validated_count}, rejected=${res.rejected_reviews_count}`,
    `- **Persistence Verified**: ${res.persistence_verified}`,
    `- **Duration**: ${res.duration_ms}ms`,
    '',
  ];

  if (res.page_classification) {
    lines.push(
      `### Page Classification`,
      `- **Page Type**: \`${res.page_classification.page_type}\` (blocked=${res.page_classification.blocked}, http=${res.page_classification.http_status ?? 'N/A'})`,
      `- **Evidence**: ${res.page_classification.evidence.join('; ') || 'None recorded'}`,
      '',
    );
  }

  if (res.error) {
    lines.push(
      `### Error Details`,
      `- **Stage**: \`${res.error.failure_stage}\``,
      `- **Error**: \`${res.error.error_name}\`: ${res.error.error_message}`,
      `- **Retry Count**: ${res.error.retry_count}`,
      `- **Browser Session Status**: \`${res.error.browser_session_status}\``,
      '',
    );
    if (res.error.stack_trace) {
      lines.push('```text', res.error.stack_trace, '```', '');
    }
  }

  lines.push(
    `### Browser Cleanup Diagnostics`,
    `- **Stagehand Close**: attempted=${res.cleanup.stagehand_close_attempted}, closed=${res.cleanup.stagehand_closed}`,
    `- **Browser Close**: attempted=${res.cleanup.browser_close_attempted}, closed=${res.cleanup.browser_closed}`,
    `- **Active Sessions**: before=${res.cleanup.active_sessions_before_cleanup}, after=${res.cleanup.active_sessions_after_cleanup}`,
    `- **Orphaned Processes**: ${res.cleanup.orphaned_process_count ?? 'not_supported'}`,
    `- **Cleanup Errors**: ${res.cleanup.cleanup_errors.length > 0 ? res.cleanup.cleanup_errors.join('; ') : 'None'}`,
    '',
    `### Stage Breakdown`,
    '| Stage | Status | Duration (ms) | Error Code | Error Message |',
    '| --- | --- | ---: | --- | --- |',
  );

  for (const s of res.stages) {
    lines.push(
      `| \`${s.stage}\` | ${s.status} | ${s.duration_ms} | ${s.error_code ?? '-'} | ${s.error_message ?? '-'} |`,
    );
  }
  lines.push('');

  return lines.join('\n');
}

export function renderDiagnosticsMarkdown(report: StagehandDiagnosticsReport): string {
  return [
    `# ProductTruth AI — Stagehand Live Diagnostics V2 Report`,
    '',
    `- **Report Version**: \`${report.report_version}\``,
    `- **Generated At**: ${report.generated_at}`,
    `- **Execution Mode**: \`${report.execution_mode}\``,
    `- **Browser Provider**: \`${report.browser_provider}\``,
    `- **Review Limit**: ${report.review_limit}`,
    `- **Overall Status**: \`${report.overall_status}\``,
    `- **Verification Claim**: \`${report.verification_claim}\``,
    '',
    formatMarketplaceSection(report.amazon),
    formatMarketplaceSection(report.flipkart),
  ].join('\n');
}

export function writeDiagnosticsArtifacts(
  report: StagehandDiagnosticsReport,
  artifactsDir: string,
): { jsonPath: string; markdownPath: string } {
  mkdirSync(artifactsDir, { recursive: true });
  const jsonPath = join(artifactsDir, 'report.json');
  const markdownPath = join(artifactsDir, 'report.md');
  writeFileSync(jsonPath, JSON.stringify(report, null, 2), 'utf8');
  writeFileSync(markdownPath, renderDiagnosticsMarkdown(report), 'utf8');
  return { jsonPath, markdownPath };
}

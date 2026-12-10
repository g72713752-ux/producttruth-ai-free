import type { SupabaseClient } from '@supabase/supabase-js';
import type { AppConfig } from '@producttruth/config';
import type { Database } from '@producttruth/database-types';
import { SupabasePipelineBackend } from '@producttruth/worker/pipeline';
import type { DomainRepositories } from './repositories/domain-repositories.interfaces';
import { SupabaseAdminUsersRepository } from './repositories/supabase-admin-users.repository';
import { SupabaseAssistantDataLabRepository } from './repositories/supabase-assistant-datalab.repository';
import { SupabaseCatalogRepository } from './repositories/supabase-catalog.repository';

export class SupabasePersistenceRepository extends SupabasePipelineBackend {
  readonly domain: DomainRepositories;

  constructor(client: SupabaseClient<Database>, config?: AppConfig) {
    super(client);

    const catalog = new SupabaseCatalogRepository(client);
    const assistantDataLab = new SupabaseAssistantDataLabRepository(client, this);
    const resolvedConfig =
      config ??
      ({
        DAILY_GLOBAL_SCRAPE_BUDGET_USD: 10,
        DEFAULT_FREE_REVIEWS_PER_PRODUCT: 20,
        DEFAULT_FREE_PRODUCTS_PER_DAY: 2,
        DEFAULT_FREE_CONCURRENT_JOBS: 1,
        DEFAULT_FREE_DAILY_REVIEWS: 40,
        SCRAPING_PROVIDER: 'fixture',
        STAGEHAND_BROWSER_PROVIDER: 'local',
        STAGEHAND_HEADLESS: true,
        STAGEHAND_BROWSER_MAX_CONCURRENCY: 1,
        AI_PROVIDER: 'mock',
        AI_MODEL: 'deepseek/deepseek-v4.1-flash-1017-free',
        OPENAI_BASE_URL: 'https://api.tokenrouter.com/v1',
      } as AppConfig);
    const adminUsers = new SupabaseAdminUsersRepository(client, resolvedConfig, this);

    this.domain = {
      products: catalog,
      comparison: catalog,
      assistant: assistantDataLab,
      dataLab: assistantDataLab,
      admin: adminUsers,
      users: adminUsers,
      budgetQuota: adminUsers,
    };
  }
}

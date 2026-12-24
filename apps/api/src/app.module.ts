import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { AdminController } from './admin/admin.controller';
import { AssistantController } from './assistant/assistant.controller';
import { AuthController } from './auth/auth.controller';
import { AdminGuard, AuthGuard } from './auth/auth.guards';
import { AuthService } from './auth/auth.service';
import { DataStoreService } from './common/data-store.service';
import { AgentRuntimeService } from './agent-runtime/agent-runtime.service';
import { CsrfProtectionMiddleware } from './common/csrf.middleware';
import { RateLimitMiddleware } from './common/rate-limit.middleware';
import { ComparisonController } from './comparison/comparison.controller';
import { ComparisonWorkflowService } from './comparison/comparison-workflow.service';
import { DataLabController } from './data-lab/data-lab.controller';
import { JobsController } from './jobs/jobs.controller';
import { PipelineRunnerService } from './jobs/pipeline-runner.service';
import { MarketplacesController } from './marketplaces/marketplaces.controller';
import { HealthController } from './monitoring/health.controller';
import { ProductsController } from './products/products.controller';
import { BudgetQuotaService } from './scraping/budget-quota.service';
import { UsersController } from './users/users.controller';
import { EvidenceService } from './evidence/evidence.service';

@Module({
  controllers: [
    HealthController,
    AuthController,
    UsersController,
    MarketplacesController,
    JobsController,
    ProductsController,
    ComparisonController,
    AssistantController,
    DataLabController,
    AdminController,
  ],
  providers: [
    CsrfProtectionMiddleware,
    ComparisonWorkflowService,
    DataStoreService,
    EvidenceService,
    AgentRuntimeService,
    AuthService,
    AuthGuard,
    AdminGuard,
    BudgetQuotaService,
    PipelineRunnerService,
  ],
  exports: [DataStoreService, AuthService, BudgetQuotaService, PipelineRunnerService],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RateLimitMiddleware, CsrfProtectionMiddleware).forRoutes('*');
  }
}

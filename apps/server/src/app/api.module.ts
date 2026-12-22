import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AccessModule } from '../common/auth/access.module';
import { IdentityModule } from '../common/auth/identity.module';
import { NotFoundFallback } from '../common/http/not-found.fallback';
import { UndeclaredInputInterceptor } from '../common/http/undeclared-input.interceptor';
import { ThrottlingModule } from '../common/throttling/throttling.module';
import { ApprovalLinksModule } from '../modules/approvals/approval-links.module';
import { ApprovalsModule } from '../modules/approvals/approvals.module';
import { AuditModule } from '../modules/audit/audit.module';
import { AuthModule } from '../modules/auth/auth.module';
import { BestTimesModule } from '../modules/best-times/best-times.module';
import { ConnectionsModule } from '../modules/connections/connections.module';
import { GoalsModule } from '../modules/goals/goals.module';
import { HealthModule } from '../modules/health/health.module';
import { HistoryModule } from '../modules/history/history.module';
import { ImportsModule } from '../modules/imports/imports.module';
import { LabelsModule } from '../modules/labels/labels.module';
import { McpModule } from '../modules/mcp/mcp.module';
import { McpIdentityModule } from '../modules/mcp/mcp-identity.module';
import { McpAuthModule } from '../modules/mcp-auth/mcp-auth.module';
import { MediaModule } from '../modules/media/media.module';
import { MetricsModule } from '../modules/metrics/metrics.module';
import { MyNotificationsModule } from '../modules/notifications/my-notifications.module';
import { PostsModule } from '../modules/posts/posts.module';
import { QueuesModule } from '../modules/queues/queues.module';
import { AgencyOverviewModule } from '../modules/reports/agency-overview.module';
import { ReportsModule } from '../modules/reports/reports.module';
import { TenancyModule } from '../modules/tenancy/tenancy.module';
import { UsersModule } from '../modules/users/users.module';
import { CoreModule } from './core.module';

/**
 * Processo `api` (ADR-005): REST em /api/v1. A ordem dos três módulos de guard importa e é a
 * ordem em que os guards globais rodam: identificar, limitar, recusar quem não tem sessão.
 */
@Module({
  imports: [
    CoreModule,
    IdentityModule,
    // Entre a identificação e o rate limit: o token do conector conta por autorização (spec 14).
    McpIdentityModule,
    ThrottlingModule,
    AccessModule,
    AgencyOverviewModule,
    ApprovalLinksModule,
    ApprovalsModule,
    AuditModule,
    AuthModule,
    BestTimesModule,
    ConnectionsModule,
    GoalsModule,
    HealthModule,
    HistoryModule,
    ImportsModule,
    LabelsModule,
    McpAuthModule,
    McpModule,
    MediaModule,
    MetricsModule,
    MyNotificationsModule,
    PostsModule,
    QueuesModule,
    ReportsModule,
    TenancyModule,
    UsersModule,
  ],
  providers: [NotFoundFallback, { provide: APP_INTERCEPTOR, useClass: UndeclaredInputInterceptor }],
})
export class ApiModule {}

import { Controller, Get, type Type } from "@nestjs/common";
import { Public } from "./auth/guards";
import { SessionController } from "./auth/session.controller";
import { CasesController } from "./agency/cases.controller";
import { ClientListController, ClientsController, DelegationsController } from "./agency/delegations.controller";
import { ComplianceController } from "./compliance/compliance.controller";
import { DevAuthController, HealthController, MeController, OrgsController } from "./controllers";
import { EmployeesController, ExportsController, StructureController } from "./employees/employees.controller";
import { DocumentsController } from "./documents/documents.controller";
import { FilesController } from "./documents/files.controller";
import { EmployeeImportsController } from "./imports/imports.controller";
import { NotificationsController } from "./notifications/notifications.controller";
import { ApiDoc } from "./openapi/api-doc";
import { LeaveController } from "./leave/leave.controller";
import { PayrollController } from "./payroll/payroll.controller";
import { BillingController, PaymentWebhookController, PlatformBillingController } from "./billing/billing.controller";
import { InsightsController } from "./insights/insights.controller";
import { AttendanceController } from "./attendance/attendance.controller";
import { AnnouncementsController } from "./announcements/announcements.controller";
import { StaffRequestsController } from "./requests/requests.controller";
import { PlatformController, SupportAccessController, SupportRequestsController } from "./platform/platform.controller";
import { buildOpenApi } from "./openapi/generate";
import { AgencyBrandController, AgencyBrandViewController } from "./agency/brand.controller";
import { PlatformContentController, PublicContentController } from "./site/content.controller";
import { PlatformLeadsController, PlatformReferralsController, ReferralsController, SiteController } from "./site/site.controller";
import { EmployeeLinkCodeController, EmployerLinkController, EmploymentRecordsController } from "./self/employer-link.controller";
import { RenewalSubmissionsController, SelfController, SelfServiceAccessController } from "./self/self-service.controller";
import { WorkerRunController } from "./worker/run.controller";
import { FamilyController, PersonalDataController, PersonalSignupController } from "./personal/personal.controller";

export const API_VERSION = "0.6.0";

/** Every controller the API can mount. The route inventory and OpenAPI document both read this list. */
export const FEATURE_CONTROLLERS: Type[] = [
  HealthController,
  MeController,
  SessionController,
  OrgsController,
  EmployeesController,
  StructureController,
  ExportsController,
  EmployeeImportsController,
  DocumentsController,
  FilesController,
  NotificationsController,
  DelegationsController,
  ClientListController,
  ClientsController,
  CasesController,
  ComplianceController,
  PlatformController,
  SupportAccessController,
  SupportRequestsController,
  SelfController,
  RenewalSubmissionsController,
  SelfServiceAccessController,
  EmployeeLinkCodeController,
  EmployerLinkController,
  EmploymentRecordsController,
  SiteController,
  PlatformLeadsController,
  ReferralsController,
  PlatformReferralsController,
  AgencyBrandController,
  AgencyBrandViewController,
  PublicContentController,
  PlatformContentController,
  PayrollController,
  LeaveController,
  StaffRequestsController,
  AnnouncementsController,
  AttendanceController,
  InsightsController,
  BillingController,
  PlatformBillingController,
  PaymentWebhookController,
  WorkerRunController,
  PersonalSignupController,
  FamilyController,
  PersonalDataController,
];

@Controller()
export class OpenApiController {
  private readonly doc = buildOpenApi([...FEATURE_CONTROLLERS, OpenApiController, DevAuthController], API_VERSION);

  @Public()
  @Get("openapi.json")
  @ApiDoc({ tag: "platform", summary: "This OpenAPI 3.1 document", responses: { 200: { description: "OpenAPI document" } } })
  openapi() {
    return this.doc;
  }
}

export const ALL_CONTROLLERS: Type[] = [...FEATURE_CONTROLLERS, OpenApiController, DevAuthController];

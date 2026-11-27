import { Controller, Get, type Type } from "@nestjs/common";
import { Public } from "./auth/guards";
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
import { PlatformController, SupportAccessController, SupportRequestsController } from "./platform/platform.controller";
import { buildOpenApi } from "./openapi/generate";

export const API_VERSION = "0.5.0";

/** Every controller the API can mount. The route inventory and OpenAPI document both read this list. */
export const FEATURE_CONTROLLERS: Type[] = [
  HealthController,
  MeController,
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
